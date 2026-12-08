import { z } from "zod";
import {
  ENGINE_LIMITS,
  ProjectIdSchema,
  SceneIdSchema,
  ScriptSceneRecordSchema,
  Sha256HexSchema,
  type ScriptVersionRecord,
} from "./script.js";

export const AnalysisProfileSchema = z.enum([
  "kr_feature",
  "global_hollywood",
]);

export type AnalysisProfile = z.infer<typeof AnalysisProfileSchema>;

export const IdempotencyKeySchema = z
  .string()
  .trim()
  .min(1, "Idempotency-Key header is required")
  .max(128, "Idempotency-Key must be <= 128 chars")
  .regex(/^[A-Za-z0-9:._-]+$/, "Invalid Idempotency-Key format");

export const AnalysisJobIdSchema = z
  .string()
  .regex(/^ANL_[A-Z0-9_]{6,48}$/, "Invalid canonical analysis jobId");

export const AnalysisOptionsSchema = z.object({
  act1EndSceneId: SceneIdSchema.optional(),
  act2EndSceneId: SceneIdSchema.optional(),
  codaStartSceneId: SceneIdSchema.optional(),
  includeFeasibilityDrafts: z.boolean().default(true),
});

export type AnalysisOptions = z.infer<typeof AnalysisOptionsSchema>;

/**
 * Minimal BFF-to-Engine analysis request DTO.
 * Production OS BFF maps `ScriptVersionRecord.id` -> `scriptVersionId` via `mapScriptVersionToAnalysisRequest`.
 */
export const CreateAnalysisRequestSchema = z.object({
  projectId: ProjectIdSchema,
  scriptVersionId: z.string().trim().min(1).max(80),
  versionNumber: z.number().int().positive(),
  title: z.string().trim().min(1).max(500),
  contentHash: Sha256HexSchema,
  profile: AnalysisProfileSchema.default("kr_feature"),
  scenes: z.array(ScriptSceneRecordSchema).min(1).max(ENGINE_LIMITS.MAX_SCENES),
  options: AnalysisOptionsSchema.optional(),
});

export type CreateAnalysisRequest = z.infer<typeof CreateAnalysisRequestSchema>;

/**
 * Explicit BFF adapter mapper converting a full Production OS `ScriptVersionRecord`
 * into the minimal `CreateAnalysisRequest` DTO without dropping OS metadata in-place.
 */
export function mapScriptVersionToAnalysisRequest(
  version: ScriptVersionRecord,
  profile: AnalysisProfile = "kr_feature",
  options?: Partial<AnalysisOptions>,
): CreateAnalysisRequest {
  return CreateAnalysisRequestSchema.parse({
    projectId: version.projectId,
    scriptVersionId: version.id,
    versionNumber: version.versionNumber,
    title: version.title,
    contentHash: version.contentHash,
    profile,
    scenes: version.scenes,
    ...(options ? { options } : {}),
  });
}

export const AdvisoryProvenanceSchema = z.object({
  advisoryOnly: z.literal(true),
  requiresHumanReview: z.literal(true),
  engineVersion: z.string().min(1),
  schemaVersion: z.literal("script-intelligence-v1"),
  generatedAt: z.iso.datetime(),
});

export type AdvisoryProvenance = z.infer<typeof AdvisoryProvenanceSchema>;

export const MethodologyMetadataSchema = z.object({
  evidenceStatus: z.literal("가정/추정"),
  referenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  ruleVersion: z.string().min(1),
  source: z.string().min(1),
});

export type MethodologyMetadata = z.infer<typeof MethodologyMetadataSchema>;

export const TurningPointSchema = z.object({
  sceneId: SceneIdSchema,
  sceneNumber: z.string(),
  cumulativePct: z.number().min(0).max(100),
  targetBandPct: z.tuple([z.number(), z.number()]),
  status: z.enum(["EARLY", "IN_BAND", "LATE"]),
});

export type TurningPoint = z.infer<typeof TurningPointSchema>;

export const SequenceMetricSchema = z.object({
  seqIndex: z.number().int().positive(),
  sceneIds: z.array(SceneIdSchema),
  sceneRange: z.string(),
  sceneCount: z.number().int().positive(),
  pctLength: z.number().min(0).max(100),
  dialogueTurns: z.number().int().nonnegative(),
  actionRatioPct: z.number().min(0).max(100),
  tensionPer1k: z.number().nonnegative(),
  emotionPer1k: z.number().nonnegative(),
  compositeIntensity: z.number().nonnegative(),
});

export type SequenceMetric = z.infer<typeof SequenceMetricSchema>;

export const SaggingZoneSchema = z.object({
  seqIndex: z.number().int().positive(),
  sceneIds: z.array(SceneIdSchema),
  sceneRange: z.string(),
  severity: z.enum(["LOW", "MEDIUM", "HIGH"]),
  reasons: z.array(z.string()),
});

export type SaggingZone = z.infer<typeof SaggingZoneSchema>;

export const CharacterSnaMetricSchema = z.object({
  character: z.string(),
  sceneCount: z.number().int().nonnegative(),
  turns: z.number().int().nonnegative(),
  dialogueChars: z.number().int().nonnegative(),
  dialogueSharePct: z.number().min(0).max(100),
  avgTurnChars: z.number().nonnegative(),
  eigenvectorCentrality: z.number().min(0).max(1),
  dominantRegister: z.string(),
});

export type CharacterSnaMetric = z.infer<typeof CharacterSnaMetricSchema>;

export const CreativeAnalysisSchema = z.object({
  actProportionsPct: z.object({
    act1: z.number(),
    act2: z.number(),
    act3: z.number(),
    coda: z.number(),
  }),
  turningPoints: z.record(z.string(), TurningPointSchema),
  sequences: z.array(SequenceMetricSchema),
  saggingZones: z.array(SaggingZoneSchema),
  charactersSna: z.array(CharacterSnaMetricSchema),
  coOccurrenceTopPairs: z.array(
    z.object({
      pair: z.tuple([z.string(), z.string()]),
      sharedScenes: z.number().int().positive(),
    }),
  ),
  voiceDistinctivenessScore: z.number().min(0).max(100),
});

export type CreativeAnalysis = z.infer<typeof CreativeAnalysisSchema>;

export const RatingSignalSceneSchema = z.object({
  sceneId: SceneIdSchema,
  sceneNumber: z.string(),
  severity: z.enum(["mild", "moderate", "strong"]),
  hits: z.array(z.string()),
});

export type RatingSignalScene = z.infer<typeof RatingSignalSceneSchema>;

export const MarketAnalysisSchema = z.object({
  primaryMarket: z.enum(["kr_kofic", "global_mpaa"]),
  currency: z.enum(["KRW", "USD"]),
  estimatedKmrb: z.enum([
    "전체관람가",
    "12세이상관람가",
    "15세이상관람가",
    "청소년관람불가",
  ]),
  estimatedMpaa: z.enum(["G", "PG", "PG-13", "R"]),
  rationale: z.string(),
  profanityScanScope: z.literal("dialogue_only"),
  violenceScenes: z.array(RatingSignalSceneSchema),
  profanityScenes: z.array(RatingSignalSceneSchema),
  drugSexScenes: z.array(RatingSignalSceneSchema),
  advisoryScaleBand: z.object({
    tier: z.enum(["indie_low", "mid_commercial", "tentpole_high"]),
    estimatedProductionBudgetMin: z.number().int().nonnegative(),
    estimatedProductionBudgetMax: z.number().int().nonnegative(),
    currency: z.enum(["KRW", "USD"]),
    note: z.string(),
  }),
  methodology: MethodologyMetadataSchema,
});

export type MarketAnalysis = z.infer<typeof MarketAnalysisSchema>;

export const VfxSceneTierSchema = z.object({
  sceneId: SceneIdSchema,
  sceneNumber: z.string(),
  location: z.string(),
  tier: z.enum(["tier1", "tier2", "tier3"]),
  cues: z.array(z.string()),
});

export type VfxSceneTier = z.infer<typeof VfxSceneTierSchema>;

export const FeasibilityAnalysisSchema = z.object({
  regions: z.record(z.string(), z.number().int().nonnegative()),
  timeOfDayCounts: z.record(z.string(), z.number().int().nonnegative()),
  timeOfDayPct: z.record(z.string(), z.number().min(0).max(100)),
  vfxScanPolicy: z.literal(
    "physical_action_separated_from_dialogue_and_screen_ui",
  ),
  vfxTierCounts: z.object({
    tier1: z.number().int().nonnegative(),
    tier2: z.number().int().nonnegative(),
    tier3: z.number().int().nonnegative(),
  }),
  estimatedVfxHoursBand: z.object({
    minHours: z.number().int().nonnegative(),
    maxHours: z.number().int().nonnegative(),
  }),
  vfxScenes: z.array(VfxSceneTierSchema),
  dialogueOnlyVfxMentions: z.array(
    z.object({
      sceneId: SceneIdSchema,
      sceneNumber: z.string(),
      cues: z.array(z.string()),
    }),
  ),
  methodology: MethodologyMetadataSchema,
});

export type FeasibilityAnalysis = z.infer<typeof FeasibilityAnalysisSchema>;

export const ScriptAnalysisReportSchema = z.object({
  provenance: AdvisoryProvenanceSchema,
  projectId: ProjectIdSchema,
  scriptVersionId: z.string(),
  versionNumber: z.number().int().positive(),
  contentHash: Sha256HexSchema,
  profile: AnalysisProfileSchema,
  summary: z.object({
    totalScenes: z.number().int().positive(),
    totalBodyNonSpaceChars: z.number().int().nonnegative(),
    totalDialogueTurns: z.number().int().nonnegative(),
  }),
  creative: CreativeAnalysisSchema,
  market: MarketAnalysisSchema,
  feasibility: FeasibilityAnalysisSchema.nullable(),
});

export type ScriptAnalysisReport = z.infer<typeof ScriptAnalysisReportSchema>;

export const AnalysisJobStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);

export type AnalysisJobStatus = z.infer<typeof AnalysisJobStatusSchema>;

export const ApiErrorBodySchema = z.object({
  error: z.object({
    code: z.enum([
      "INVALID_INPUT",
      "UNAUTHORIZED",
      "UNSUPPORTED_FORMAT",
      "UNSUPPORTED_MEDIA_TYPE",
      "PAYLOAD_TOO_LARGE",
      "NOT_FOUND",
      "IDEMPOTENCY_CONFLICT",
      "PARSE_FAILED",
      "ENGINE_UNAVAILABLE",
      "ANALYSIS_TIMEOUT",
    ]),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});

export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;

/**
 * Unified top-level job response DTO:
 * Both `advisoryOnly: true` and `requiresHumanReview: true` are guaranteed at top-level
 * and mirrored inside `report.provenance` when `status === "succeeded"`.
 */
export const AnalysisJobResponseSchema = z.object({
  jobId: AnalysisJobIdSchema,
  projectId: ProjectIdSchema,
  idempotencyKey: IdempotencyKeySchema,
  status: AnalysisJobStatusSchema,
  advisoryOnly: z.literal(true),
  requiresHumanReview: z.literal(true),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  report: ScriptAnalysisReportSchema.nullable(),
  error: ApiErrorBodySchema.shape.error.nullable(),
});

export type AnalysisJobResponse = z.infer<typeof AnalysisJobResponseSchema>;

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  engine: z.literal("script-intelligence"),
  schemaVersion: z.literal("script-intelligence-v1"),
  backend: z.enum(["deterministic", "hybrid"]),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
