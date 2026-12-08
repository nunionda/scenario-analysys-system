import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  CreateAnalysisRequestSchema,
  ScriptAnalysisReportSchema,
} from "./analysis.js";
import {
  computeScenesHash,
  normalizeScenesWithPersistentIds,
  type ScriptSceneRecord,
} from "./script.js";

describe("Production OS domain contracts (Zod v4)", () => {
  const pilotV1Scenes: ScriptSceneRecord[] = [
    {
      sceneId: "SCN_PILOT_S001",
      sceneNumber: "S001",
      heading: "S#1. 소품실 내부 - 낮",
      location: "구로 세트장 B동 소품실",
      timeOfDay: "낮",
      characters: ["현우", "소품실장"],
      blocks: [
        {
          type: "Action",
          text: "먼지 쌓인 선반 사이로 오후 햇빛이 비스듬히 들어온다. 현우가 조심스럽게 문을 열고 소품실 안으로 들어선다.",
        },
        { type: "Character", text: "현우" },
        {
          type: "Dialogue",
          text: "실장님, 어제 말씀하신 B동 상자가 여기 있습니까?",
        },
        { type: "Character", text: "소품실장" },
        {
          type: "Dialogue",
          text: "안쪽 작업대 위에 올려뒀네. 낡아서 경첩 조심하게.",
        },
        {
          type: "Action",
          text: "현우가 나무 상자 뚜껑을 열자 녹슨 천 아래에서 황동 열쇠가 드러난다.",
        },
      ],
    },
  ];

  test("computeScenesHash matches marionette-production-os p1-runtime.ts byte-for-byte", () => {
    const expected = createHash("sha256")
      .update(JSON.stringify(pilotV1Scenes))
      .digest("hex");
    expect(computeScenesHash(pilotV1Scenes)).toBe(expected);
  });

  test("normalizeScenesWithPersistentIds preserves explicit sceneId and falls back to sceneNumber match", () => {
    const normalized = normalizeScenesWithPersistentIds(
      "PRJ_PILOT",
      [
        {
          sceneId: "SCN_PILOT_S001",
          sceneNumber: "S001",
          heading: "S#1. 소품실 내부 - 낮",
          blocks: [{ type: "Action", text: "지문" }],
        },
        {
          sceneNumber: "S002",
          heading: "S#2. 복도 - 밤",
          blocks: [{ type: "Action", text: "복도 지문" }],
        },
        {
          sceneNumber: "S#12A",
          heading: "S#12A. 옥상 - 새벽",
          blocks: [{ type: "Action", text: "신규 씬" }],
        },
      ],
      [{ sceneId: "SCN_PILOT_S002", sceneNumber: "S002" }],
    );

    expect(normalized[0]?.sceneId).toBe("SCN_PILOT_S001");
    expect(normalized[1]?.sceneId).toBe("SCN_PILOT_S002");
    expect(normalized[2]?.sceneNumber).toBe("S012A");
    expect(normalized[2]?.sceneId).toMatch(/^SCN_PILOT_[A-F0-9]{8}$/);
  });

  test("rejects duplicate explicit sceneId with INVALID_INPUT", () => {
    expect(() =>
      normalizeScenesWithPersistentIds("PRJ_PILOT", [
        {
          sceneId: "SCN_PILOT_S001",
          sceneNumber: "S001",
          heading: "S#1. A - 낮",
          blocks: [],
        },
        {
          sceneId: "SCN_PILOT_S001",
          sceneNumber: "S002",
          heading: "S#2. B - 밤",
          blocks: [],
        },
      ]),
    ).toThrow(/Duplicate sceneId/);
  });

  test("CreateAnalysisRequestSchema rejects invalid projectId, contentHash, or empty scenes", () => {
    const validHash = computeScenesHash(pilotV1Scenes);

    expect(
      CreateAnalysisRequestSchema.safeParse({
        projectId: "BAD_ID",
        scriptVersionId: "SCR_PILOT_V1",
        versionNumber: 1,
        title: "테스트",
        contentHash: validHash,
        scenes: pilotV1Scenes,
      }).success,
    ).toBe(false);

    expect(
      CreateAnalysisRequestSchema.safeParse({
        projectId: "PRJ_PILOT",
        scriptVersionId: "SCR_PILOT_V1",
        versionNumber: 1,
        title: "테스트",
        contentHash: "not-a-sha256",
        scenes: pilotV1Scenes,
      }).success,
    ).toBe(false);

    expect(
      CreateAnalysisRequestSchema.safeParse({
        projectId: "PRJ_PILOT",
        scriptVersionId: "SCR_PILOT_V1",
        versionNumber: 1,
        title: "테스트",
        contentHash: validHash,
        scenes: [],
      }).success,
    ).toBe(false);
  });

  test("CreateAnalysisRequestSchema defaults profile to kr_feature", () => {
    const parsed = CreateAnalysisRequestSchema.parse({
      projectId: "PRJ_PILOT",
      scriptVersionId: "SCR_PILOT_V1",
      versionNumber: 1,
      title: "테스트",
      contentHash: computeScenesHash(pilotV1Scenes),
      scenes: pilotV1Scenes,
    });
    expect(parsed.profile).toBe("kr_feature");
  });

  test("ScriptAnalysisReportSchema enforces advisoryOnly: true and requiresHumanReview: true", () => {
    const badReport = {
      provenance: {
        advisoryOnly: false,
        requiresHumanReview: true,
        engineVersion: "0.1.0",
        schemaVersion: "script-intelligence-v1",
        generatedAt: "2026-12-08T12:00:00.000Z",
      },
    };
    expect(ScriptAnalysisReportSchema.safeParse(badReport).success).toBe(false);
  });
});
