import { describe, expect, test } from "vitest";
import { isEngineError } from "../contracts/errors.js";
import {
  computeScenesHash,
  type ScriptSceneRecord,
} from "../contracts/script.js";
import { parseScreenplayToScenes } from "../fetcher/parser.js";
import { runDeterministicAnalysis } from "./analyzeScript.js";

function buildSampleScenes(): ScriptSceneRecord[] {
  return [
    {
      sceneId: "SCN_PILOT_S001",
      sceneNumber: "S001",
      heading: "S#1. 서울 구로 세트장 소품실 - 낮",
      location: "서울 구로 세트장 소품실",
      timeOfDay: "낮",
      characters: ["현우", "소품실장"],
      blocks: [
        {
          type: "Action",
          text: "조명이 깜빡이다가 불빛이 꺼져 어둠이 내려앉는다. 모니터 화면에 경고 메시지가 뜬다.",
        },
        { type: "Character", text: "현우" },
        {
          type: "Dialogue",
          text: "실장님, 어제 말씀하신 상자가 여기 있습니까? 폭발 같은 건 없었죠?",
        },
        { type: "Character", text: "소품실장" },
        {
          type: "Dialogue",
          text: "안쪽 작업대 위에 올려뒀네. 낡아서 경첩 조심하게.",
        },
      ],
    },
    {
      sceneId: "SCN_PILOT_S002",
      sceneNumber: "S002",
      heading: "S#2. 마포대교 북단 - 밤",
      location: "마포대교 북단",
      timeOfDay: "밤",
      characters: ["현우", "태오"],
      blocks: [
        {
          type: "Action",
          text: "거대한 폭음과 함께 강화유리가 산산조각 나며 화염이 치솟는다. 총성이 울린다.",
        },
        { type: "Character", text: "태오" },
        { type: "Dialogue", text: "젠장, 지금 당장 빠져나가야 해!" },
        { type: "Character", text: "현우" },
        { type: "Dialogue", text: "가족과의 약속을 지킬 겁니다. 끝까지 함께 가겠습니다." },
      ],
    },
  ];
}

describe("Deterministic Script Intelligence Engine (P2)", () => {
  test("produces advisoryOnly report with kr_feature (KMRB + KOFIC KRW) and Article 2 methodology provenance", () => {
    const scenes = buildSampleScenes();
    const report = runDeterministicAnalysis({
      projectId: "PRJ_PILOT",
      scriptVersionId: "SCR_PILOT_V1",
      versionNumber: 1,
      title: "오후의 소품실",
      contentHash: computeScenesHash(scenes),
      profile: "kr_feature",
      scenes,
    });

    expect(report.provenance.advisoryOnly).toBe(true);
    expect(report.provenance.requiresHumanReview).toBe(true);
    expect(report.provenance.schemaVersion).toBe("script-intelligence-v1");

    // Article 2 methodology metadata
    expect(report.market.methodology.evidenceStatus).toBe("가정/추정");
    expect(report.market.methodology.referenceDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(report.feasibility?.methodology.evidenceStatus).toBe("가정/추정");

    // Market Intelligence: Korea default + dialogue-only profanity anti-false-positive
    expect(report.market.primaryMarket).toBe("kr_kofic");
    expect(report.market.currency).toBe("KRW");
    expect(report.market.profanityScanScope).toBe("dialogue_only");
    expect(
      report.market.profanityScenes.some((s) => s.sceneId === "SCN_PILOT_S001"),
    ).toBe(false);
    expect(
      report.market.profanityScenes.some((s) => s.sceneId === "SCN_PILOT_S002"),
    ).toBe(true);

    // Feasibility: physical VFX Tier 3 separated from dialogue-only mention
    expect(report.feasibility?.vfxTierCounts.tier3).toBe(1);
    expect(
      report.feasibility?.vfxScenes.find((s) => s.sceneId === "SCN_PILOT_S002")
        ?.tier,
    ).toBe("tier3");
    expect(
      report.feasibility?.vfxScenes.find((s) => s.sceneId === "SCN_PILOT_S001")
        ?.tier,
    ).toBe("tier1");
  });

  test("[P2-2 & P2-7] includeFeasibilityDrafts: false omits feasibility without changing market budget tier", () => {
    const scenes = buildSampleScenes();
    const withFeasibility = runDeterministicAnalysis({
      projectId: "PRJ_PILOT",
      scriptVersionId: "SCR_PILOT_V1",
      versionNumber: 1,
      title: "Feasibility Enabled",
      contentHash: computeScenesHash(scenes),
      profile: "kr_feature",
      scenes,
      options: { includeFeasibilityDrafts: true },
    });

    const withoutFeasibility = runDeterministicAnalysis({
      projectId: "PRJ_PILOT",
      scriptVersionId: "SCR_PILOT_V1",
      versionNumber: 1,
      title: "Feasibility Disabled",
      contentHash: computeScenesHash(scenes),
      profile: "kr_feature",
      scenes,
      options: { includeFeasibilityDrafts: false },
    });

    expect(withFeasibility.feasibility).not.toBeNull();
    expect(withoutFeasibility.feasibility).toBeNull();
    expect(withoutFeasibility.market.advisoryScaleBand).toEqual(
      withFeasibility.market.advisoryScaleBand,
    );
    expect(withoutFeasibility.market.advisoryScaleBand.tier).toBe(
      "mid_commercial",
    );
  });

  test("[P1-2] parser output with >240 char heading round-trips cleanly into analysis engine", () => {
    const longLocation = "서울특별시 영등포구 여의도동 대형 스튜디오 세트장 ".repeat(10).trim();
    const raw = `S#1. ${longLocation} / 낮\n\n현우가 대본을 확인한다.\n`;
    const parsed = parseScreenplayToScenes(raw, { projectId: "PRJ_PILOT" });
    expect(parsed.scenes[0]!.heading.length).toBeGreaterThan(240);

    const report = runDeterministicAnalysis({
      projectId: "PRJ_PILOT",
      scriptVersionId: "SCR_PILOT_V1",
      versionNumber: 1,
      title: parsed.title,
      contentHash: parsed.contentHash,
      profile: "kr_feature",
      scenes: parsed.scenes,
    });

    expect(report.summary.totalScenes).toBe(1);
    expect(report.contentHash).toBe(parsed.contentHash);
  });

  test("supports global_hollywood profile (MPAA + USD)", () => {
    const scenes = buildSampleScenes();
    const report = runDeterministicAnalysis({
      projectId: "PRJ_GLOBAL",
      scriptVersionId: "SCR_GLOBAL_V1",
      versionNumber: 1,
      title: "Global Action Draft",
      contentHash: computeScenesHash(scenes),
      profile: "global_hollywood",
      scenes,
    });

    expect(report.market.primaryMarket).toBe("global_mpaa");
    expect(report.market.currency).toBe("USD");
    expect(report.market.advisoryScaleBand.currency).toBe("USD");
  });

  test("rejects mismatched contentHash with INVALID_INPUT", () => {
    const scenes = buildSampleScenes();
    try {
      runDeterministicAnalysis({
        projectId: "PRJ_PILOT",
        scriptVersionId: "SCR_PILOT_V1",
        versionNumber: 1,
        title: "Tampered",
        contentHash: "0".repeat(64),
        profile: "kr_feature",
        scenes,
      });
      expect.unreachable("Expected contentHash mismatch error");
    } catch (error) {
      expect(isEngineError(error)).toBe(true);
      if (isEngineError(error)) {
        expect(error.code).toBe("INVALID_INPUT");
      }
    }
  });
});
