import { describe, expect, test } from "vitest";
import { exportFdx, importFdx } from "./fdxParser.js";
import {
  detectScreenplayFormat,
  parseFountain,
  parseScreenplayToScenes,
} from "./parser.js";

describe("Legacy Fountain parser", () => {
  test("parses simple English Fountain script", () => {
    const script = `
EXT. BRICK'S PATIO - DAY

A SUN-DRENCHED patio. BRICK (30s) sits alone.

BRICK
(to himself)
I'm just a brick in the wall.

CUT TO:
    `.trim();

    const elements = parseFountain(script);

    expect(elements).toEqual([
      {
        type: "scene_heading",
        text: "EXT. BRICK'S PATIO - DAY",
        metadata: { setting: "EXT.", location: "BRICK'S PATIO", time: "DAY" },
      },
      { type: "action", text: "A SUN-DRENCHED patio. BRICK (30s) sits alone." },
      { type: "character", text: "BRICK" },
      { type: "parenthetical", text: "(to himself)" },
      { type: "dialogue", text: "I'm just a brick in the wall." },
      { type: "transition", text: "CUT TO:" },
    ]);
  });

  test("does not misclassify Korean action lines as character names", () => {
    const script = `
INT. SEOUL OFFICE - NIGHT

현우가 조심스럽게 문을 열고 들어온다.
비 오는 창밖을 바라본다.
    `.trim();

    const elements = parseFountain(script);
    expect(elements.filter((e) => e.type === "character")).toHaveLength(0);
    expect(elements.filter((e) => e.type === "action")).toHaveLength(2);
  });
});

describe("Multi-format screenplay parser (FDX / Chungmuro / Fountain)", () => {
  test("parses Chungmuro indent format with dramatis personae and alphanumeric scene suffix", () => {
    const script = `
[주요 등장인물]
- 현우 (30대, 남): 소품팀 스태프
- 소품실장 (50대, 남): 베테랑 관리자

---

S#1. 구로 세트장 소품실 / 낮 (KST 14:00)

먼지 쌓인 선반 사이로 오후 햇빛이 비스듬히 들어온다.

                현우
          (조심스럽게)
      실장님, 어제 말씀하신 상자가 여기 있습니까?

                소품실장
      안쪽 작업대 위에 올려뒀네.

S#12A. 세트장 옥상 / 밤

차가운 바람이 분다.
    `.trim();

    expect(detectScreenplayFormat(script)).toBe("chungmuro_indent");
    const parsed = parseScreenplayToScenes(script, {
      projectId: "PRJ_PILOT",
      title: "오후의 소품실",
      existingScenes: [{ sceneId: "SCN_PILOT_S001", sceneNumber: "S001" }],
    });

    expect(parsed.format).toBe("chungmuro_indent");
    expect(parsed.dramatisPersonae).toEqual(["현우", "소품실장"]);
    expect(parsed.scenes).toHaveLength(2);
    expect(parsed.scenes[0]?.sceneId).toBe("SCN_PILOT_S001");
    expect(parsed.scenes[0]?.location).toBe("구로 세트장 소품실");
    expect(parsed.scenes[0]?.timeOfDay).toBe("낮");
    expect(parsed.scenes[0]?.characters).toEqual(["현우", "소품실장"]);
    expect(parsed.scenes[0]?.blocks).toEqual([
      {
        type: "Action",
        text: "먼지 쌓인 선반 사이로 오후 햇빛이 비스듬히 들어온다.",
      },
      { type: "Character", text: "현우" },
      { type: "Parenthetical", text: "조심스럽게" },
      {
        type: "Dialogue",
        text: "실장님, 어제 말씀하신 상자가 여기 있습니까?",
      },
      { type: "Character", text: "소품실장" },
      { type: "Dialogue", text: "안쪽 작업대 위에 올려뒀네." },
    ]);
    expect(parsed.scenes[1]?.sceneNumber).toBe("S012A");
    expect(parsed.scenes[1]?.blocks).toEqual([
      { type: "Action", text: "차가운 바람이 분다." },
    ]);
    expect(parsed.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(parsed.sourceSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  test("parses Chungmuro heading format with inline bold and quoted colon dialogue", () => {
    const script = `
### S#001. 마포대교 북단 / 심야

거센 빗줄기가 쏟아진다.

**윤서**: "시간 지났어요. 지금 움직여야 합니다."
태오: "먼저 차 대기시켜."
    `.trim();

    const parsed = parseScreenplayToScenes(script, {
      projectId: "PRJ_SEOUL_NOIR",
    });

    expect(parsed.format).toBe("chungmuro_heading");
    expect(parsed.scenes[0]?.characters).toEqual(["윤서", "태오"]);
    expect(parsed.scenes[0]?.blocks).toEqual([
      { type: "Action", text: "거센 빗줄기가 쏟아진다." },
      { type: "Character", text: "윤서" },
      { type: "Dialogue", text: "시간 지났어요. 지금 움직여야 합니다." },
      { type: "Character", text: "태오" },
      { type: "Dialogue", text: "먼저 차 대기시켜." },
    ]);
  });

  test("round-trips FDX while preserving persistent SceneId and rejecting XXE", () => {
    const xml = exportFdx({
      title: "오후의 소품실",
      scenes: [
        {
          sceneId: "SCN_PILOT_S001",
          sceneNumber: "S001",
          heading: "S#1. 소품실 내부 - 낮",
          blocks: [
            { type: "Action", text: "현우가 문을 연다." },
            { type: "Character", text: "현우" },
            { type: "Dialogue", text: "여기 있군요." },
          ],
        },
      ],
    });

    const parsed = parseScreenplayToScenes(xml, { projectId: "PRJ_PILOT" });
    expect(parsed.format).toBe("fdx");
    expect(parsed.title).toBe("오후의 소품실");
    expect(parsed.scenes[0]?.sceneId).toBe("SCN_PILOT_S001");
    expect(parsed.scenes[0]?.location).toBe("소품실 내부");
    expect(parsed.scenes[0]?.timeOfDay).toBe("낮");

    const xxeXml = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><FinalDraft><Content><Paragraph Type="Action"><Text>&xxe;</Text></Paragraph></Content></FinalDraft>`;
    expect(() => importFdx(xxeXml)).toThrow(/DOCTYPE and ENTITY/);
  });
});
