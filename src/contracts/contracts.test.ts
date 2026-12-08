import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  AnalysisJobResponseSchema,
  CreateAnalysisRequestSchema,
  mapScriptVersionToAnalysisRequest,
  ScriptAnalysisReportSchema,
} from "./analysis.js";
import {
  computeScenesHash,
  normalizeScenesWithPersistentIds,
  ScriptVersionRecordSchema,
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

  test("computeScenesHash matches marionette-production-os p1-runtime.ts byte-for-byte regardless of JS object key order", () => {
    const expected = createHash("sha256")
      .update(JSON.stringify(pilotV1Scenes))
      .digest("hex");
    expect(computeScenesHash(pilotV1Scenes)).toBe(expected);

    // Reorder every key in scene and block objects
    const reordered: ScriptSceneRecord[] = [
      {
        blocks: pilotV1Scenes[0]!.blocks.map(
          (b) => ({ text: b.text, type: b.type }),
        ),
        characters: [...pilotV1Scenes[0]!.characters],
        timeOfDay: pilotV1Scenes[0]!.timeOfDay,
        location: pilotV1Scenes[0]!.location,
        heading: pilotV1Scenes[0]!.heading,
        sceneNumber: pilotV1Scenes[0]!.sceneNumber,
        sceneId: pilotV1Scenes[0]!.sceneId,
      },
    ];
    expect(computeScenesHash(reordered)).toBe(expected);
  });

  test("[P1-1] preserves persistent sceneId across S12A / S#12A / S012A normalization and pre-reserves trailing explicit sceneId", () => {
    const normalized = normalizeScenesWithPersistentIds(
      "PRJ_PILOT",
      [
        // Scene 0 has NO explicit ID but matches S001; Scene 2 explicitly claims SCN_PILOT_S001!
        // Pre-reservation ensures Scene 2 keeps SCN_PILOT_S001 and Scene 0 gets a fresh ID instead of causing duplicate failure.
        {
          sceneNumber: "S001",
          heading: "S#1. 새 오프닝 - 낮",
          blocks: [{ type: "Action", text: "신규 오프닝" }],
        },
        {
          sceneNumber: "S#12A",
          heading: "S#12A. 수정 씬 - 밤",
          blocks: [{ type: "Action", text: "수정된 씬" }],
        },
        {
          sceneId: "SCN_PILOT_S001",
          sceneNumber: "S002",
          heading: "S#2. 기존 오프닝 이동 - 낮",
          blocks: [{ type: "Action", text: "이동된 씬" }],
        },
      ],
      [
        { sceneId: "SCN_PILOT_S001", sceneNumber: "S001" },
        { sceneId: "SCN_PILOT_EXISTING_12A", sceneNumber: "S12A" },
      ],
    );

    expect(normalized[0]?.sceneId).not.toBe("SCN_PILOT_S001");
    expect(normalized[0]?.sceneId).toMatch(/^SCN_PILOT_[A-F0-9]{8}$/);
    expect(normalized[1]?.sceneId).toBe("SCN_PILOT_EXISTING_12A");
    expect(normalized[1]?.sceneNumber).toBe("S12A");
    expect(normalized[2]?.sceneId).toBe("SCN_PILOT_S001");
  });

  test("[P1-1] rejects ambiguous existing sceneNumber normalization collision", () => {
    expect(() =>
      normalizeScenesWithPersistentIds(
        "PRJ_PILOT",
        [
          {
            sceneNumber: "S#12A",
            heading: "S#12A. 충돌 테스트 - 낮",
            blocks: [],
          },
        ],
        [
          { sceneId: "SCN_PILOT_A", sceneNumber: "S12A" },
          { sceneId: "SCN_PILOT_B", sceneNumber: "S012A" },
        ],
      ),
    ).toThrow(/normalization collision/);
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

  test("[P1-2] accepts Production OS valid scenes with >240 char headings and >500 scenes", () => {
    const longHeading = `S#1. ${"아주 긴 로케이션 설명 ".repeat(20)} - 낮`;
    expect(longHeading.length).toBeGreaterThan(240);

    const manyScenes: ScriptSceneRecord[] = Array.from(
      { length: 505 },
      (_, idx) => ({
        sceneId: `SCN_PILOT_S${String(idx + 1).padStart(4, "0")}`,
        sceneNumber: `S${String(idx + 1).padStart(3, "0")}`,
        heading: idx === 0 ? longHeading : `S#${idx + 1}. 세트 - 낮`,
        location: "세트",
        timeOfDay: "낮",
        characters: [],
        blocks: [{ type: "Action", text: "지문" }],
      }),
    );

    const parsed = CreateAnalysisRequestSchema.safeParse({
      projectId: "PRJ_PILOT",
      scriptVersionId: "SCR_PILOT_V1",
      versionNumber: 1,
      title: "대용량 장편 시나리오",
      contentHash: computeScenesHash(manyScenes),
      scenes: manyScenes,
    });
    expect(parsed.success).toBe(true);
  });

  test("[P2-1] maps full Production OS ScriptVersionRecord to CreateAnalysisRequest and enforces top-level requiresHumanReview", () => {
    const osVersion = ScriptVersionRecordSchema.parse({
      id: "SCR_PILOT_V2",
      projectId: "PRJ_PILOT",
      versionNumber: 2,
      title: "오후의 소품실 — 개정고 v2",
      contentHash: computeScenesHash(pilotV1Scenes),
      authorId: "acc-writer",
      authorName: "김서연",
      status: "approved",
      revisionNote: "인서트 지문 보강",
      scenes: pilotV1Scenes,
      approvedBy: "acc-director",
      approvedRole: "direction_ad_director",
      approvedAt: "2026-12-06T09:15:00+09:00",
      approvalReason: "프로덕션 기준본 승인",
      createdAt: "2026-12-06T08:40:00+09:00",
    });

    expect(osVersion.authorId).toBe("acc-writer");
    expect(osVersion.approvedBy).toBe("acc-director");

    // [P2-5] Draft version with explicit null approval fields MUST succeed
    const draftWithExplicitNulls = ScriptVersionRecordSchema.safeParse({
      id: "SCR_PILOT_V1",
      projectId: "PRJ_PILOT",
      versionNumber: 1,
      title: "초고 v1",
      contentHash: computeScenesHash(pilotV1Scenes),
      authorId: "acc-writer",
      authorName: "김서연",
      status: "draft",
      revisionNote: "초고 등록",
      scenes: pilotV1Scenes,
      approvedBy: null,
      approvedRole: null,
      approvedAt: null,
      approvalReason: null,
      createdAt: "2026-12-05T14:00:00+09:00",
    });
    expect(draftWithExplicitNulls.success).toBe(true);

    // [P2-5] Missing required author/approval keys MUST be rejected
    const missingRequiredKeys = ScriptVersionRecordSchema.safeParse({
      id: "SCR_PILOT_V1",
      projectId: "PRJ_PILOT",
      versionNumber: 1,
      title: "초고 v1",
      contentHash: computeScenesHash(pilotV1Scenes),
      status: "draft",
      scenes: pilotV1Scenes,
      createdAt: "2026-12-05T14:00:00+09:00",
    });
    expect(missingRequiredKeys.success).toBe(false);

    const req = mapScriptVersionToAnalysisRequest(osVersion, "kr_feature", {
      includeFeasibilityDrafts: false,
    });
    expect(req.scriptVersionId).toBe("SCR_PILOT_V2");
    expect(req.options?.includeFeasibilityDrafts).toBe(false);

    // Top-level requiresHumanReview must be literal true
    expect(
      AnalysisJobResponseSchema.safeParse({
        jobId: "ANL_1234567890AB",
        projectId: "PRJ_PILOT",
        idempotencyKey: "k1",
        status: "queued",
        advisoryOnly: true,
        requiresHumanReview: false,
        createdAt: "2026-12-08T12:00:00.000Z",
        updatedAt: "2026-12-08T12:00:00.000Z",
        report: null,
        error: null,
      }).success,
    ).toBe(false);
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
