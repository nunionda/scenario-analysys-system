import { describe, expect, test } from "vitest";
import { isEngineError } from "../contracts/errors.js";
import {
  extractPdfText,
  MAX_PDF_BYTES,
  parsePdfBytesToScenes,
  parsePdfToFountainElements,
} from "./pdfParser.js";

interface PdfLineSpec {
  x: number;
  y: number;
  text: string;
}

/**
 * Builds a valid multi-page PDF 1.4 document with explicit X/Y coordinates (`Tm` matrix)
 * and a ToUnicode CMap supporting both ASCII and Unicode (including Hangul) glyphs
 * so Vitest verifies real `unpdf` low-level X-coordinate indentation restoration.
 */
function createPositionedMultiPagePdf(
  pages: readonly (readonly PdfLineSpec[])[],
): Uint8Array {
  // Collect unique characters to map into a simple 1-byte custom font + ToUnicode CMap
  const uniqueChars: string[] = [];
  const charToCode = new Map<string, number>();
  for (const page of pages) {
    for (const line of page) {
      for (const ch of line.text) {
        if (!charToCode.has(ch)) {
          const code = 33 + uniqueChars.length; // start at 0x21 ('!')
          charToCode.set(ch, code);
          uniqueChars.push(ch);
        }
      }
    }
  }

  const bfCharEntries = uniqueChars
    .map((ch, idx) => {
      const codeHex = (33 + idx).toString(16).toUpperCase().padStart(2, "0");
      const utf16Hex = ch
        .codePointAt(0)!
        .toString(16)
        .toUpperCase()
        .padStart(4, "0");
      return `<${codeHex}> <${utf16Hex}>`;
    })
    .join("\n");

  const toUnicodeStream = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<00> <FF>",
    "endcodespacerange",
    `${uniqueChars.length} beginbfchar`,
    bfCharEntries,
    "endbfchar",
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  ].join("\n");

  const objects: string[] = [];
  // Obj 1: Catalog, Obj 2: Pages, Obj 3: Font, Obj 4: ToUnicode CMap
  const pageObjIds: number[] = [];
  const firstPageObjId = 5;
  for (let i = 0; i < pages.length; i += 1) {
    pageObjIds.push(firstPageObjId + i * 2);
  }

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`,
  );
  objects.push(
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier /FirstChar 32 /LastChar 255 /ToUnicode 4 0 R >>\nendobj\n",
  );
  objects.push(
    `4 0 obj\n<< /Length ${Buffer.byteLength(toUnicodeStream, "utf8")} >>\nstream\n${toUnicodeStream}\nendstream\nendobj\n`,
  );

  for (let i = 0; i < pages.length; i += 1) {
    const pageId = firstPageObjId + i * 2;
    const contentId = pageId + 1;
    const ops = [
      "BT",
      "/F1 12 Tf",
      ...pages[i]!.map((line) => {
        const hexBytes = Array.from(line.text)
          .map((ch) => charToCode.get(ch)!.toString(16).toUpperCase().padStart(2, "0"))
          .join("");
        return `1 0 0 1 ${line.x} ${line.y} Tm <${hexBytes}> Tj`;
      }),
      "ET",
    ].join("\n");

    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>\nendobj\n`,
    );
    objects.push(
      `${contentId} 0 obj\n<< /Length ${Buffer.byteLength(ops, "utf8")} >>\nstream\n${ops}\nendstream\nendobj\n`,
    );
  }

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

describe("PDF Parser (unpdf X/Y indentation restoration / Node 22 ESM)", () => {
  test("exports legacy helper function", () => {
    expect(typeof parsePdfToFountainElements).toBe("function");
  });

  test("[P1-3] restores Chungmuro indentation from X coordinates across multi-page Korean PDF with speaker, parenthetical, and dialogue", async () => {
    // Baseline left margin X=72; 12pt Courier ~7.2pt/char
    // Speaker at X=220 (~20 cols -> >=14 spaces), Parenthetical at X=160 (~12 cols -> >=10 spaces), Dialogue at X=120 (~7 cols -> 4..13 spaces)
    const pdfBytes = createPositionedMultiPagePdf([
      [
        { x: 72, y: 720, text: "S#1. 서울 세트장 소품실 / 낮" },
        { x: 72, y: 690, text: "현우가 조심스럽게 문을 연다." },
        { x: 220, y: 660, text: "현우" },
        { x: 160, y: 644, text: "(낮은 목소리로)" },
        { x: 120, y: 628, text: "실장님, 여기 계십니까?" },
      ],
      [
        { x: 72, y: 720, text: "S#2. 복도 / 밤" },
        { x: 220, y: 690, text: "소품실장" },
        { x: 120, y: 674, text: "안쪽 작업대를 확인하게." },
      ],
    ]);

    const parsed = await parsePdfBytesToScenes(pdfBytes, {
      projectId: "PRJ_PILOT",
    });

    expect(parsed.totalPages).toBe(2);
    expect(parsed.layoutPreserved).toBe(true);
    expect(parsed.format).toBe("chungmuro_indent");
    expect(parsed.scenes).toHaveLength(2);
    expect(parsed.scenes[0]?.characters).toEqual(["현우"]);
    expect(parsed.scenes[0]?.blocks).toEqual([
      { type: "Action", text: "현우가 조심스럽게 문을 연다." },
      { type: "Character", text: "현우" },
      { type: "Parenthetical", text: "낮은 목소리로" },
      { type: "Dialogue", text: "실장님, 여기 계십니까?" },
    ]);
    expect(parsed.scenes[1]?.characters).toEqual(["소품실장"]);
    expect(parsed.scenes[1]?.blocks).toEqual([
      { type: "Character", text: "소품실장" },
      { type: "Dialogue", text: "안쪽 작업대를 확인하게." },
    ]);
  });

  test("[P1-2] preserves active speaker for Korean dialogue continuing across a PDF page break while unindented Action resets it", async () => {
    const pdfBytes = createPositionedMultiPagePdf([
      [
        { x: 72, y: 720, text: "S#1. 서울 세트장 소품실 / 낮" },
        { x: 220, y: 690, text: "현우" },
        { x: 120, y: 674, text: "첫 번째 페이지 끝의 대사입니다." },
      ],
      [
        // Continues indented dialogue on page 2 -> MUST stay Dialogue under 현우
        { x: 120, y: 720, text: "두 번째 페이지로 이어지는 대사입니다." },
        // Unindented Action immediately after -> MUST reset speaker and become Action
        { x: 72, y: 690, text: "현우가 조용히 문을 닫는다." },
      ],
    ]);

    const parsed = await parsePdfBytesToScenes(pdfBytes, {
      projectId: "PRJ_PILOT",
    });

    expect(parsed.totalPages).toBe(2);
    expect(parsed.scenes).toHaveLength(1);
    expect(parsed.scenes[0]?.characters).toEqual(["현우"]);
    expect(parsed.scenes[0]?.blocks).toEqual([
      { type: "Character", text: "현우" },
      {
        type: "Dialogue",
        text: "첫 번째 페이지 끝의 대사입니다. 두 번째 페이지로 이어지는 대사입니다.",
      },
      { type: "Action", text: "현우가 조용히 문을 닫는다." },
    ]);
  });

  test("[P1-1] starts a new Fountain Character on page 2 line 1 (ALICE on p1 -> BOB on p2)", async () => {
    const pdfBytes = createPositionedMultiPagePdf([
      [
        { x: 72, y: 720, text: "INT. STUDIO ROOM - DAY" },
        { x: 72, y: 690, text: "Alice stands near the door." },
        { x: 220, y: 660, text: "ALICE" },
        { x: 140, y: 644, text: "Are you ready to start?" },
      ],
      [
        { x: 220, y: 720, text: "BOB" },
        { x: 140, y: 704, text: "Yes, let us begin now." },
      ],
    ]);

    const parsed = await parsePdfBytesToScenes(pdfBytes, {
      projectId: "PRJ_PILOT",
    });

    expect(parsed.format).toBe("fountain");
    expect(parsed.scenes).toHaveLength(1);
    expect(parsed.scenes[0]?.characters).toEqual(["ALICE", "BOB"]);
    expect(parsed.scenes[0]?.blocks).toEqual([
      { type: "Action", text: "Alice stands near the door." },
      { type: "Character", text: "ALICE" },
      { type: "Dialogue", text: "Are you ready to start?" },
      { type: "Character", text: "BOB" },
      { type: "Dialogue", text: "Yes, let us begin now." },
    ]);
  });

  test("[P1-2] infers per-page minX so shifted margin on page 2 (p1 X=72, p2 X=120) does not merge Action into Dialogue", async () => {
    const pdfBytes = createPositionedMultiPagePdf([
      [
        { x: 72, y: 720, text: "S#1. 첫 번째 방 / 낮" },
        { x: 72, y: 690, text: "현우가 책상에 앉아 있다." },
      ],
      [
        // Shifted left margin X=120 on page 2
        { x: 120, y: 720, text: "S#2. 두 번째 방 / 밤" },
        { x: 268, y: 690, text: "태오" },
        { x: 168, y: 674, text: "지금 바로 출발하자." },
        { x: 120, y: 644, text: "태오가 급히 문을 열고 나간다." },
      ],
    ]);

    const parsed = await parsePdfBytesToScenes(pdfBytes, {
      projectId: "PRJ_PILOT",
    });

    expect(parsed.format).toBe("chungmuro_indent");
    expect(parsed.scenes).toHaveLength(2);
    expect(parsed.scenes[1]?.characters).toEqual(["태오"]);
    expect(parsed.scenes[1]?.blocks).toEqual([
      { type: "Character", text: "태오" },
      { type: "Dialogue", text: "지금 바로 출발하자." },
      { type: "Action", text: "태오가 급히 문을 열고 나간다." },
    ]);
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
