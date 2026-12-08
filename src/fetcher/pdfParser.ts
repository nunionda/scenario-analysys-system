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
function reconstructPageTextWithIndentation(
  rawItems: readonly RawPdfTextItem[],
  documentMinX?: number,
): { text: string; layoutPreserved: boolean } {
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
    return { text: "", layoutPreserved: false };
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
    return { text: "", layoutPreserved: false };
  }

  const pageMinX = Math.min(...nonEmptyBuckets.map((b) => b.items[0]!.x));
  const minX = documentMinX !== undefined ? Math.min(documentMinX, pageMinX) : pageMinX;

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

  // Estimate normal line spacing to insert blank lines on vertical gaps (paragraph breaks)
  const yGaps: number[] = [];
  for (let i = 1; i < nonEmptyBuckets.length; i += 1) {
    const gap = nonEmptyBuckets[i - 1]!.y - nonEmptyBuckets[i]!.y;
    if (gap > 0) yGaps.push(gap);
  }
  yGaps.sort((a, b) => a - b);
  const normalLineGap =
    yGaps.length > 0 ? yGaps[Math.floor(yGaps.length / 2)]! : 14;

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

  return {
    text: outputLines.join("\n"),
    layoutPreserved,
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
      const allPageItems: RawPdfTextItem[][] = [];
      let documentMinX = Number.POSITIVE_INFINITY;

      for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
        const page = await pdf.getPage(pageNum);
        const content = await page.getTextContent();
        const items = content.items as RawPdfTextItem[];
        allPageItems.push(items);
        for (const raw of items) {
          if (isPositionedItem(raw) && raw.str.trim().length > 0) {
            const tx = raw.transform[4]!;
            if (tx < documentMinX) documentMinX = tx;
          }
        }
      }

      const resolvedMinX = Number.isFinite(documentMinX)
        ? documentMinX
        : undefined;

      const pageTexts: string[] = [];
      let anyLayoutPreserved = false;

      for (const items of allPageItems) {
        const reconstructed = reconstructPageTextWithIndentation(
          items,
          resolvedMinX,
        );
        if (reconstructed.layoutPreserved) {
          anyLayoutPreserved = true;
        }
        if (reconstructed.text.trim().length > 0) {
          pageTexts.push(reconstructed.text);
        }
      }

      // Join pages with a single newline (NOT an artificial blank line) so dialogue continuing
      // across a page break preserves the active speaker while unindented Action naturally resets it.
      const text = pageTexts.join("\n");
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
