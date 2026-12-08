import { readFile } from "node:fs/promises";
import { extractText, getDocumentProxy } from "unpdf";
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
}

/**
 * Pure byte-array PDF text extractor using `unpdf` (Node 22 ESM + Vitest safe, no canvas polyfills).
 * Never logs raw screenplay text.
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
      const result = await extractText(pdf, { mergePages: true });
      const text = typeof result.text === "string" ? result.text : "";
      if (text.trim().length === 0) {
        throw new EngineError(
          "PARSE_FAILED",
          "PDF document contained no extractable text",
          { sourceSha256 },
        );
      }
      return {
        text,
        totalPages: result.totalPages,
        sourceSha256,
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
      "Failed to extract text from PDF document",
      { sourceSha256 },
    );
  }
}

export async function parsePdfBytesToScenes(
  bytes: Uint8Array,
  options: ParseScreenplayOptions,
): Promise<ParsedScreenplayResult & { totalPages: number }> {
  const extracted = await extractPdfText(bytes);
  const parsed = parseScreenplayToScenes(extracted.text, options);
  return {
    ...parsed,
    sourceSha256: extracted.sourceSha256,
    totalPages: extracted.totalPages,
  };
}

export async function parsePdfFileToScenes(
  filePath: string,
  options: ParseScreenplayOptions,
): Promise<ParsedScreenplayResult & { totalPages: number }> {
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
