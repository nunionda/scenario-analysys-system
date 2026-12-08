import { describe, expect, test } from "vitest";
import { isEngineError } from "../contracts/errors.js";
import { ENGINE_LIMITS } from "../contracts/script.js";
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
  test("parses Chungmuro indent format including S#12A.방 (no space after dot) and dramatis personae", () => {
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

S#12A.방 / 밤

차가운 바람이 분다.
    `.trim();

    expect(detectScreenplayFormat(script)).toBe("chungmuro_indent");
    const parsed = parseScreenplayToScenes(script, {
      projectId: "PRJ_PILOT",
      title: "오후의 소품실",
      existingScenes: [
        { sceneId: "SCN_PILOT_S001", sceneNumber: "S001" },
        { sceneId: "SCN_PILOT_S12A", sceneNumber: "S12A" },
      ],
    });

    expect(parsed.format).toBe("chungmuro_indent");
    expect(parsed.dramatisPersonae).toEqual(["현우", "소품실장"]);
    expect(parsed.scenes).toHaveLength(2);
    expect(parsed.scenes[0]?.sceneId).toBe("SCN_PILOT_S001");
    expect(parsed.scenes[0]?.location).toBe("구로 세트장 소품실");
    expect(parsed.scenes[0]?.timeOfDay).toBe("낮");
    expect(parsed.scenes[1]?.sceneId).toBe("SCN_PILOT_S12A");
    expect(parsed.scenes[1]?.sceneNumber).toBe("S12A");
    expect(parsed.scenes[1]?.location).toBe("방");
    expect(parsed.scenes[1]?.timeOfDay).toBe("밤");
  });

  test("[P2-3] supports Fountain #12A# scene number stripping, forced .heading, forced @speaker, and rejects >8192 char line", () => {
    const script = `
INT. ROOFTOP - NIGHT #12A#

Rain pours down.

@McClane
Welcome to the party.

.FLASHBACK CORRIDOR - DAY #12B#

@현우
(낮게)
기억이 돌아온다.
    `.trim();

    const parsed = parseScreenplayToScenes(script, {
      projectId: "PRJ_PILOT",
    });

    expect(parsed.format).toBe("fountain");
    expect(parsed.scenes).toHaveLength(2);
    expect(parsed.scenes[0]?.sceneNumber).toBe("S12A");
    expect(parsed.scenes[0]?.timeOfDay).toBe("NIGHT");
    expect(parsed.scenes[0]?.heading).toBe("INT. ROOFTOP - NIGHT");
    expect(parsed.scenes[0]?.characters).toEqual(["McClane"]);

    expect(parsed.scenes[1]?.sceneNumber).toBe("S12B");
    expect(parsed.scenes[1]?.location).toBe("FLASHBACK CORRIDOR");
    expect(parsed.scenes[1]?.timeOfDay).toBe("DAY");
    expect(parsed.scenes[1]?.characters).toEqual(["현우"]);

    const overlongLine = `INT. ROOM - DAY\n\n${"가".repeat(ENGINE_LIMITS.MAX_LINE_LENGTH + 1)}`;
    try {
      parseScreenplayToScenes(overlongLine, { projectId: "PRJ_PILOT" });
      expect.unreachable("Expected overlong line to throw INVALID_INPUT");
    } catch (error) {
      expect(isEngineError(error)).toBe(true);
      if (isEngineError(error)) {
        expect(error.code).toBe("INVALID_INPUT");
      }
    }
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
  });

  test("[P1-1 & P2-2] FDX preserves mixed explicit/existing SceneId, concatenates multi-Text runs, rejects truncated FDX & XXE", () => {
    const multiRunFdx = `<?xml version="1.0" encoding="UTF-8"?>
<FinalDraft DocumentType="Script" Template="No" Version="5">
  <TitlePage><Content><Paragraph Type="Title"><Text>오후의 </Text><Text>소품실</Text></Paragraph></Content></TitlePage>
  <Content>
    <Paragraph Type="Scene Heading" Number="S12A">
      <Text>S#12A. 소품실 </Text><Text>내부 - 낮</Text>
    </Paragraph>
    <Paragraph Type="Action">
      <Text>현우가 </Text><Text>문을 연다.</Text>
    </Paragraph>
    <Paragraph Type="Scene Heading" Number="S001" SceneId="SCN_PILOT_EXPLICIT">
      <Text>S#1. 복도 - 밤</Text>
    </Paragraph>
    <Paragraph Type="Action"><Text>복도가 어둡다.</Text></Paragraph>
  </Content>
</FinalDraft>`;

    const parsed = parseScreenplayToScenes(multiRunFdx, {
      projectId: "PRJ_PILOT",
      existingScenes: [{ sceneId: "SCN_PILOT_12A", sceneNumber: "S12A" }],
    });

    expect(parsed.title).toBe("오후의 소품실");
    expect(parsed.scenes[0]?.sceneId).toBe("SCN_PILOT_12A");
    expect(parsed.scenes[0]?.sceneNumber).toBe("S12A");
    expect(parsed.scenes[0]?.heading).toBe("S#12A. 소품실 내부 - 낮");
    expect(parsed.scenes[0]?.blocks[0]?.text).toBe("현우가 문을 연다.");
    expect(parsed.scenes[1]?.sceneId).toBe("SCN_PILOT_EXPLICIT");

    // Round-trip export
    const exported = exportFdx({
      title: parsed.title,
      scenes: parsed.scenes.map((s) => ({
        sceneId: s.sceneId,
        sceneNumber: s.sceneNumber,
        heading: s.heading,
        blocks: s.blocks,
      })),
    });
    expect(importFdx(exported).scenes).toHaveLength(2);

    // Truncated FDX missing </FinalDraft> MUST fail without echoing arbitrary tag names
    const truncatedFdx = `<?xml version="1.0"?><FinalDraft><Content><Paragraph Type="Scene Heading"><Text>S#1. 방 - 낮</Text></Paragraph></Content>`;
    expect(() => importFdx(truncatedFdx)).toThrow(/truncated document/);

    // [P2-1] Quoted attribute containing `>` and CDATA containing comment-like literal MUST parse verbatim
    const quotedGtFdx = `<?xml version="1.0" encoding="UTF-8"?>
<!-- real XML comment outside CDATA -->
<FinalDraft DocumentType="Script" Version="5">
  <Content>
    <Paragraph Label="Act 1 > Beat 2" Type="Scene Heading" Number="S001">
      <Text><![CDATA[S#1. 소품실 > 내부 - 낮]]></Text>
    </Paragraph>
    <Paragraph Type="Action"><Text><![CDATA[모니터에 <!-- LITERAL_COMMENT --> 표시된다.]]></Text></Paragraph>
  </Content>
</FinalDraft>`;
    const quotedParsed = importFdx(quotedGtFdx);
    expect(quotedParsed.scenes).toHaveLength(1);
    expect(quotedParsed.scenes[0]?.heading).toBe("S#1. 소품실 > 내부 - 낮");
    expect(quotedParsed.scenes[0]?.blocks[0]?.text).toBe(
      "모니터에 <!-- LITERAL_COMMENT --> 표시된다.",
    );

    // XXE MUST fail
    const xxeXml = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><FinalDraft><Content><Paragraph Type="Action"><Text>&xxe;</Text></Paragraph></Content></FinalDraft>`;
    expect(() => importFdx(xxeXml)).toThrow(/DOCTYPE and ENTITY/);
  });

  test("[P1-1] enforces shared speaker/sceneNumber limits at parser boundary (limit passes, limit+1 fails)", () => {
    const speaker200 = "A".repeat(200);
    const speaker201 = "A".repeat(201);
    const okSpeaker = parseScreenplayToScenes(
      `INT. ROOM - DAY\n\n@${speaker200}\nHello.`,
      { projectId: "PRJ_PILOT" },
    );
    expect(okSpeaker.scenes[0]?.characters[0]).toBe(speaker200);
    expect(() =>
      parseScreenplayToScenes(`INT. ROOM - DAY\n\n@${speaker201}\nHello.`, {
        projectId: "PRJ_PILOT",
      }),
    ).toThrow(/contract limits/);

    const sceneNum64 = "X".repeat(64);
    const sceneNum65 = "X".repeat(65);
    const okSceneNum = parseScreenplayToScenes(
      `INT. ROOM - DAY #${sceneNum64}#\n\nAction.`,
      { projectId: "PRJ_PILOT" },
    );
    expect(okSceneNum.scenes[0]?.sceneNumber).toBe(sceneNum64);
    expect(() =>
      parseScreenplayToScenes(`INT. ROOM - DAY #${sceneNum65}#\n\nAction.`, {
        projectId: "PRJ_PILOT",
      }),
    ).toThrow(/contract limits/);
  });
});
