import { analyzeCreative } from "../analyzer/creativeAnalyzer.js";
import {
  CreateAnalysisRequestSchema,
  ScriptAnalysisReportSchema,
  type CreateAnalysisRequest,
  type ScriptAnalysisReport,
} from "../contracts/analysis.js";
import { EngineError } from "../contracts/errors.js";
import { computeScenesHash } from "../contracts/script.js";
import { analyzeFeasibility } from "../feasibility/feasibilityAnalyzer.js";
import { predictMarket } from "../predictor/marketPredictor.js";

export const ENGINE_VERSION = "0.1.0";

/**
 * Deterministic Script Intelligence orchestrator.
 * Always validates input/output contracts, verifies canonical key-order-independent contentHash,
 * honors `options.includeFeasibilityDrafts`, and enforces `advisoryOnly: true`.
 */
export function runDeterministicAnalysis(
  rawInput: CreateAnalysisRequest,
): ScriptAnalysisReport {
  const parsed = CreateAnalysisRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new EngineError("INVALID_INPUT", "Invalid analysis request payload", {
      issueCount: parsed.error.issues.length,
    });
  }

  const input = parsed.data;

  // Guard duplicate sceneId in incoming scenes
  const seenIds = new Set<string>();
  for (const scene of input.scenes) {
    if (seenIds.has(scene.sceneId)) {
      throw new EngineError(
        "INVALID_INPUT",
        `Duplicate sceneId ${scene.sceneId} in request`,
      );
    }
    seenIds.add(scene.sceneId);
  }

  // Verify contentHash integrity using canonical key-order-independent Production OS hashing
  const computedHash = computeScenesHash(input.scenes);
  if (computedHash !== input.contentHash) {
    throw new EngineError(
      "INVALID_INPUT",
      "contentHash mismatch with provided scenes payload",
    );
  }

  const { creative, totalBodyNonSpaceChars, totalDialogueTurns } =
    analyzeCreative(input.scenes, {
      act1EndSceneId: input.options?.act1EndSceneId,
      act2EndSceneId: input.options?.act2EndSceneId,
      codaStartSceneId: input.options?.codaStartSceneId,
    });

  // Always compute feasibility signals for consistent market scale estimation;
  // `includeFeasibilityDrafts: false` only omits the feasibility section from the returned report.
  const computedFeasibility = analyzeFeasibility(input.scenes);
  const includeFeasibility = input.options?.includeFeasibilityDrafts ?? true;

  const market = predictMarket(input.scenes, {
    profile: input.profile,
    vfxTier3Count: computedFeasibility.vfxTierCounts.tier3,
    vfxTier2Count: computedFeasibility.vfxTierCounts.tier2,
  });

  const report: ScriptAnalysisReport = {
    provenance: {
      advisoryOnly: true,
      requiresHumanReview: true,
      engineVersion: ENGINE_VERSION,
      schemaVersion: "script-intelligence-v1",
      generatedAt: new Date().toISOString(),
    },
    projectId: input.projectId,
    scriptVersionId: input.scriptVersionId,
    versionNumber: input.versionNumber,
    contentHash: input.contentHash,
    profile: input.profile,
    summary: {
      totalScenes: input.scenes.length,
      totalBodyNonSpaceChars,
      totalDialogueTurns,
    },
    creative,
    market,
    feasibility: includeFeasibility ? computedFeasibility : null,
  };

  return ScriptAnalysisReportSchema.parse(report);
}
