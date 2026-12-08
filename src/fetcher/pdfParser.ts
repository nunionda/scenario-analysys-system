import { readFile } from "node:fs/promises";
import { getDocumentProxy } from "unpdf";
import { EngineError, isEngineError } from "../contracts/errors.js";
import { computeBytesSha256 } from "../contracts/script.js";
import {
  parseFountain,
  parseScreenplayToScenes,
  type ParsedScreenplayResult,
  type ParseScreenplayOptions,
  type ScriptElement,
} from "./parser.js";

export const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MiB

export interface ExtractedPdfResult {
  text: string;
  totalPages: number;
  sourceSha256: string;
  layoutPreserved: boolean;
}

interface PositionedTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
}

interface RawPdfTextItem {
  str?: unknown;
  transform?: unknown;
  width?: unknown;
  height?: unknown;
}

function isPositionedItem(item: RawPdfTextItem): item is {
  str: string;
  transform: number[];
  width?: number;
  height?: number;
} {
  return (
    typeof item.str === "string" &&
    Array.isArray(item.transform) &&
    item.transform.length >= 6 &&
    typeof item.transform[4] === "number" &&
    typeof item.transform[5] === "number"
  );
}

/**
 * Reconstructs visual lines and leading indentation from PDF text item X/Y coordinates
 * so Chungmuro indented speakers (14+ spaces), parentheticals (10+ spaces), and dialogue (4-13 spaces)
 * are preserved instead of flattened.
 */
interface ReconstructedPage {
  text: string;
  layoutPreserved: boolean;
  pageMinX: number;
  lastLineX: number;
  lastLineIndentCols: number;
}

const CHUNGMURO_HEADING_PREFIX_RE = /^\s*(?:#{1,4}\s*)?(?:\*\*)?S#\s*\d+[A-Za-z]?/u;

/**
 * Reconstructs visual lines and leading indentation from PDF text item X/Y coordinates
 * using per-page margin inference. Previous-page margin is only used as a continuation hint
 * when the previous page ended on an indented dialogue line and the current page starts at
 * that same X coordinate with no further-left margin on the page.
 */
function reconstructPageTextWithIndentation(
  rawItems: readonly RawPdfTextItem[],
  prevPageHint?: { pageMinX: number; lastLineX: number; lastLineIndentCols: number },
): ReconstructedPage {
  const positioned: PositionedTextItem[] = [];
  for (const raw of rawItems) {
    if (!isPositionedItem(raw)) continue;
    if (raw.str.length === 0) continue;
    const tx = raw.transform[4]!;
    const ty = raw.transform[5]!;
    const fontSize = Math.max(
      6,
      Math.abs(raw.transform[0] ?? 12),
      typeof raw.height === "number" ? raw.height : 0,
    );
    const width =
      typeof raw.width === "number" && raw.width > 0
        ? raw.width
        : raw.str.length * fontSize * 0.55;
    positioned.push({ str: raw.str, x: tx, y: ty, width, fontSize });
  }

  if (positioned.length === 0) {
    return {
      text: "",
      layoutPreserved: false,
      pageMinX: 0,
      lastLineX: 0,
      lastLineIndentCols: 0,
    };
  }

  // Group items by Y coordinate (within 2.5pt tolerance)
  const lineBuckets: Array<{ y: number; items: PositionedTextItem[] }> = [];
  for (const item of positioned) {
    const existing = lineBuckets.find((b) => Math.abs(b.y - item.y) <= 2.5);
    if (existing) {
      existing.items.push(item);
    } else {
      lineBuckets.push({ y: item.y, items: [item] });
    }
  }

  // Top-to-bottom (descending Y), left-to-right (ascending X)
  lineBuckets.sort((a, b) => b.y - a.y);
  for (const bucket of lineBuckets) {
    bucket.items.sort((a, b) => a.x - b.x);
  }

  const nonEmptyBuckets = lineBuckets.filter((b) =>
    b.items.some((i) => i.str.trim().length > 0),
  );
  if (nonEmptyBuckets.length === 0) {
    return {
      text: "",
      layoutPreserved: false,
      pageMinX: 0,
      lastLineX: 0,
      lastLineIndentCols: 0,
    };
  }

  const pageMinX = Math.min(...nonEmptyBuckets.map((b) => b.items[0]!.x));
  const firstBucketText = nonEmptyBuckets[0]!.items.map((i) => i.str).join("");
  const firstLineX = nonEmptyBuckets[0]!.items[0]!.x;

  // Use per-page minX by default; only borrow prevPageHint.pageMinX when this page has no
  // left-margin lines and starts at the exact dialogue-continuation X of the previous page.
  const isDialogueContinuationOnlyPage =
    prevPageHint !== undefined &&
    prevPageHint.lastLineIndentCols >= 4 &&
    prevPageHint.pageMinX < pageMinX - 4 &&
    Math.abs(firstLineX - prevPageHint.lastLineX) <= 6 &&
    Math.abs(pageMinX - prevPageHint.lastLineX) <= 6 &&
    !CHUNGMURO_HEADING_PREFIX_RE.test(firstBucketText);

  const minX = isDialogueContinuationOnlyPage ? prevPageHint.pageMinX : pageMinX;

  // Estimate average character cell width from font size (standard monospace/screenplay ~0.55 * fontSize)
  const charWidths: number[] = [];
  for (const item of positioned) {
    const trimmedLen = item.str.trim().length;
    if (trimmedLen > 0 && item.width > 0) {
      charWidths.push(item.width / Math.max(item.str.length, 1));
    }
  }
  charWidths.sort((a, b) => a - b);
  const medianCharWidth =
    charWidths.length > 0
      ? Math.max(4, Math.min(14, charWidths[Math.floor(charWidths.length / 2)]!))
      : 6;

  // Estimate single-line spacing using lower quartile (25th percentile) so pages with
  // multiple paragraph breaks still detect blank lines accurately.
  const yGaps: number[] = [];
  for (let i = 1; i < nonEmptyBuckets.length; i += 1) {
    const gap = nonEmptyBuckets[i - 1]!.y - nonEmptyBuckets[i]!.y;
    if (gap > 0) yGaps.push(gap);
  }
  yGaps.sort((a, b) => a - b);
  const normalLineGap =
    yGaps.length > 0
      ? Math.max(8, yGaps[Math.floor(yGaps.length * 0.25)]!)
      : 14;

  const outputLines: string[] = [];
  for (let i = 0; i < nonEmptyBuckets.length; i += 1) {
    const bucket = nonEmptyBuckets[i]!;
    if (i > 0) {
      const prevY = nonEmptyBuckets[i - 1]!.y;
      const gap = prevY - bucket.y;
      if (gap > normalLineGap * 1.45) {
        outputLines.push("");
      }
    }

    const firstItem = bucket.items[0]!;
    const indentCols = Math.max(
      0,
      Math.min(40, Math.round((firstItem.x - minX) / medianCharWidth)),
    );

    let lineText = " ".repeat(indentCols);
    let prevEndX = firstItem.x;
    for (let j = 0; j < bucket.items.length; j += 1) {
      const it = bucket.items[j]!;
      if (j > 0) {
        const horizGap = it.x - prevEndX;
        if (horizGap > medianCharWidth * 0.6) {
          const spaces = Math.max(
            1,
            Math.min(8, Math.round(horizGap / medianCharWidth)),
          );
          lineText += " ".repeat(spaces);
        }
      }
      lineText += it.str;
      prevEndX = it.x + it.width;
    }

    outputLines.push(lineText.trimEnd());
  }

  const distinctX = new Set(
    nonEmptyBuckets.map((b) => Math.round(b.items[0]!.x)),
  );
  const layoutPreserved = distinctX.size > 0;
  const lastBucket = nonEmptyBuckets[nonEmptyBuckets.length - 1]!;
  const lastLineX = lastBucket.items[0]!.x;
  const lastLineIndentCols = Math.max(
    0,
    Math.min(40, Math.round((lastLineX - minX) / medianCharWidth)),
  );

  return {
    text: outputLines.join("\n"),
    layoutPreserved,
    pageMinX: minX,
    lastLineX,
    lastLineIndentCols,
  };
}

/**
 * Pure byte-array PDF text extractor using `unpdf` low-level `getDocumentProxy` + page X/Y coordinates
 * (Node 22 ESM + Vitest safe, no canvas polyfills). Never logs raw screenplay text.
 */
export async function extractPdfText(
  bytes: Uint8Array,
): Promise<ExtractedPdfResult> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new EngineError("INVALID_INPUT", "PDF byte buffer must be non-empty");
  }
  if (bytes.byteLength > MAX_PDF_BYTES) {
    throw new EngineError(
      "PAYLOAD_TOO_LARGE",
      `PDF payload exceeds maximum allowed size (${MAX_PDF_BYTES} bytes)`,
    );
  }

  const sourceSha256 = computeBytesSha256(bytes);

  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    try {
      const totalPages = pdf.numPages;
      const pageTexts: string[] = [];
      let anyLayoutPreserved = false;
      let prevPageHint:
        | { pageMinX: number; lastLineX: number; lastLineIndentCols: number }
        | undefined;

      for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
        const page = await pdf.getPage(pageNum);
        const content = await page.getTextContent();
        const reconstructed = reconstructPageTextWithIndentation(
          content.items as RawPdfTextItem[],
          prevPageHint,
        );
        if (reconstructed.layoutPreserved) {
          anyLayoutPreserved = true;
        }
        if (reconstructed.text.trim().length > 0) {
          pageTexts.push(reconstructed.text);
          prevPageHint = {
            pageMinX: reconstructed.pageMinX,
            lastLineX: reconstructed.lastLineX,
            lastLineIndentCols: reconstructed.lastLineIndentCols,
          };
        }
      }

      // Join pages with a form-feed (`\f`) sentinel so downstream parsers distinguish PDF page
      // boundaries from real blank lines (allowing new Fountain speakers on page N+1 while
      // preserving indented dialogue continuation).
      const text = pageTexts.join("\n\f\n");
      if (text.trim().length === 0) {
        throw new EngineError(
          "PARSE_FAILED",
          "PDF document contained no extractable text (scanned/image-only PDF is unsupported)",
          { sourceSha256 },
        );
      }

      return {
        text,
        totalPages,
        sourceSha256,
        layoutPreserved: anyLayoutPreserved,
      };
    } finally {
      const destroyable = pdf as { destroy?: () => Promise<void> };
      if (typeof destroyable.destroy === "function") {
        await destroyable.destroy();
      }
    }
  } catch (error) {
    if (isEngineError(error)) {
      throw error;
    }
    throw new EngineError(
      "PARSE_FAILED",
      "Failed to extract positioned text from PDF document",
      { sourceSha256 },
    );
  }
}

export async function parsePdfBytesToScenes(
  bytes: Uint8Array,
  options: ParseScreenplayOptions,
): Promise<
  ParsedScreenplayResult & { totalPages: number; layoutPreserved: boolean }
> {
  const extracted = await extractPdfText(bytes);
  if (!extracted.layoutPreserved) {
    throw new EngineError(
      "PARSE_FAILED",
      "PDF lacks X/Y layout coordinates required for reliable screenplay parsing",
      { sourceSha256: extracted.sourceSha256 },
    );
  }
  const parsed = parseScreenplayToScenes(extracted.text, options);
  return {
    ...parsed,
    sourceSha256: extracted.sourceSha256,
    totalPages: extracted.totalPages,
    layoutPreserved: extracted.layoutPreserved,
  };
}

export async function parsePdfFileToScenes(
  filePath: string,
  options: ParseScreenplayOptions,
): Promise<
  ParsedScreenplayResult & { totalPages: number; layoutPreserved: boolean }
> {
  const buffer = await readFile(filePath);
  return parsePdfBytesToScenes(new Uint8Array(buffer), options);
}

/**
 * Legacy helper retained for backward compatibility with earlier Fountain extraction callers.
 */
export async function parsePdfToFountainElements(
  filePath: string,
): Promise<ScriptElement[]> {
  const buffer = await readFile(filePath);
  const extracted = await extractPdfText(new Uint8Array(buffer));
  return parseFountain(extracted.text);
}
