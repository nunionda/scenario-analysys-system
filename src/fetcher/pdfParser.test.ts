import { describe, expect, test } from "vitest";
import { isEngineError } from "../contracts/errors.js";
import {
  extractPdfText,
  MAX_PDF_BYTES,
  parsePdfBytesToScenes,
  parsePdfToFountainElements,
} from "./pdfParser.js";

/**
 * Builds a minimal valid single-page PDF 1.4 document containing ASCII text lines
 * so Vitest verifies real `unpdf` extraction without external binary fixtures.
 */
function createMinimalPdfBytes(lines: readonly string[]): Uint8Array {
  const escaped = lines.map((line) =>
    line.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)"),
  );
  const contentOps = [
    "BT",
    "/F1 12 Tf",
    "72 720 Td",
    ...escaped.flatMap((line, i) => (i === 0 ? [`(${line}) Tj`] : ["0 -16 Td", `(${line}) Tj`])),
    "ET",
  ].join("\n");

  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${Buffer.byteLength(contentOps, "utf8")} >>\nstream\n${contentOps}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];

  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, "utf8"));
    body += obj;
  }

  const xrefOffset = Buffer.byteLength(body, "utf8");
  body += `xref\n0 ${objects.length + 1}\n`;
  body += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return new Uint8Array(Buffer.from(body, "utf8"));
}

describe("PDF Parser (unpdf / Node 22 ESM)", () => {
  test("exports legacy helper function", () => {
    expect(typeof parsePdfToFountainElements).toBe("function");
  });

  test("extracts screenplay text and computes sourceSha256 from a valid PDF buffer", async () => {
    const pdfBytes = createMinimalPdfBytes([
      "INT. STUDIO LAB - DAY",
      "A bright room with a desk.",
    ]);

    const extracted = await extractPdfText(pdfBytes);
    expect(extracted.totalPages).toBe(1);
    expect(extracted.text).toContain("INT. STUDIO LAB - DAY");
    expect(extracted.sourceSha256).toMatch(/^[a-f0-9]{64}$/);

    const parsed = await parsePdfBytesToScenes(pdfBytes, {
      projectId: "PRJ_PILOT",
    });
    expect(parsed.scenes).toHaveLength(1);
    expect(parsed.scenes[0]?.heading).toContain("INT. STUDIO LAB - DAY");
    expect(parsed.sourceSha256).toBe(extracted.sourceSha256);
  });

  test("throws PARSE_FAILED for corrupted PDF bytes", async () => {
    const corrupted = new Uint8Array(Buffer.from("not a valid pdf file"));
    try {
      await extractPdfText(corrupted);
      expect.unreachable("Expected extractPdfText to reject corrupted PDF");
    } catch (error) {
      expect(isEngineError(error)).toBe(true);
      if (isEngineError(error)) {
        expect(error.code).toBe("PARSE_FAILED");
        expect(error.statusCode).toBe(422);
      }
    }
  });

  test("throws PAYLOAD_TOO_LARGE when PDF exceeds MAX_PDF_BYTES", async () => {
    const oversized = new Uint8Array(MAX_PDF_BYTES + 1);
    try {
      await extractPdfText(oversized);
      expect.unreachable("Expected extractPdfText to reject oversized PDF");
    } catch (error) {
      expect(isEngineError(error)).toBe(true);
      if (isEngineError(error)) {
        expect(error.code).toBe("PAYLOAD_TOO_LARGE");
        expect(error.statusCode).toBe(413);
      }
    }
  });
});
