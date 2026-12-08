import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { EngineError } from "./errors.js";

/**
 * Single authoritative engine guardrail limits shared across parser and analysis DTOs.
 * Generous enough to accept any valid Production OS ScriptSceneRecord while protecting memory/CPU.
 */
export const ENGINE_LIMITS = {
  MAX_SCENES: 2000,
  MAX_LINE_LENGTH: 8192,
  MAX_HEADING_CHARS: 2000,
  MAX_METADATA_CHARS: 2000,
  MAX_CHARACTER_NAME_CHARS: 200,
  MAX_BLOCK_TEXT_CHARS: 50_000,
} as const;

export const ProjectIdSchema = z
  .string()
  .regex(/^PRJ_[A-Z0-9_]{2,40}$/, "Expected canonical projectId (PRJ_<CODE>)");

export const SceneIdSchema = z
  .string()
  .regex(/^SCN_[A-Z0-9_]{2,64}$/, "Expected canonical sceneId (SCN_<CODE>_...)");

export const Sha256HexSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/, "Expected lowercase 64-char SHA-256 hex");

export const ScriptBlockTypeSchema = z.enum([
  "Action",
  "Character",
  "Dialogue",
  "Parenthetical",
]);

export type ScriptBlockType = z.infer<typeof ScriptBlockTypeSchema>;

export const ScriptBlockSchema = z.object({
  type: ScriptBlockTypeSchema,
  text: z.string().max(ENGINE_LIMITS.MAX_BLOCK_TEXT_CHARS),
});

export type ScriptBlock = z.infer<typeof ScriptBlockSchema>;

export const ScriptSceneInputSchema = z.object({
  sceneId: z.string().trim().min(1).max(64).optional(),
  sceneNumber: z.string().trim().min(1).max(64),
  heading: z.string().max(ENGINE_LIMITS.MAX_HEADING_CHARS),
  location: z.string().max(ENGINE_LIMITS.MAX_METADATA_CHARS).optional(),
  timeOfDay: z.string().max(ENGINE_LIMITS.MAX_METADATA_CHARS).optional(),
  characters: z
    .array(z.string().max(ENGINE_LIMITS.MAX_CHARACTER_NAME_CHARS))
    .optional(),
  blocks: z.array(ScriptBlockSchema),
});

export type ScriptSceneInput = z.infer<typeof ScriptSceneInputSchema>;

/**
 * Mirrors Production OS `ScriptSceneRecord` (`p1-runtime.ts`) without mutating whitespace
 * during validation so contentHash verification remains exact.
 */
export const ScriptSceneRecordSchema = z.object({
  sceneId: SceneIdSchema,
  sceneNumber: z
    .string()
    .max(64)
    .refine((v) => v.trim().length > 0, "sceneNumber must be non-empty"),
  heading: z
    .string()
    .max(ENGINE_LIMITS.MAX_HEADING_CHARS)
    .refine((v) => v.trim().length > 0, "heading must be non-empty"),
  location: z.string().max(ENGINE_LIMITS.MAX_METADATA_CHARS),
  timeOfDay: z.string().max(ENGINE_LIMITS.MAX_METADATA_CHARS),
  characters: z.array(
    z
      .string()
      .max(ENGINE_LIMITS.MAX_CHARACTER_NAME_CHARS)
      .refine((v) => v.trim().length > 0, "character name must be non-empty"),
  ),
  blocks: z.array(ScriptBlockSchema),
});

export type ScriptSceneRecord = z.infer<typeof ScriptSceneRecordSchema>;

/**
 * Full Production OS `ScriptVersionRecord` mirror (`p1-runtime.ts` L46-62).
 * All author/revision/approval keys are required (nullable when draft) so missing keys are rejected.
 */
export const ScriptVersionRecordSchema = z.object({
  id: z.string().trim().min(1).max(80),
  projectId: ProjectIdSchema,
  versionNumber: z.number().int().positive(),
  title: z.string().trim().min(1).max(500),
  contentHash: Sha256HexSchema,
  authorId: z.string().min(1),
  authorName: z.string().min(1),
  status: z.enum(["draft", "approved"]),
  revisionNote: z.string(),
  scenes: z.array(ScriptSceneRecordSchema).min(1).max(ENGINE_LIMITS.MAX_SCENES),
  approvedBy: z.string().nullable(),
  approvedRole: z.string().nullable(),
  approvedAt: z.string().nullable(),
  approvalReason: z.string().nullable(),
  createdAt: z.string().min(1),
});

export type ScriptVersionRecord = z.infer<typeof ScriptVersionRecordSchema>;

export const ScreenplayFormatSchema = z.enum([
  "fdx",
  "chungmuro_heading",
  "chungmuro_indent",
  "fountain",
  "pdf",
]);

export type ScreenplayFormat = z.infer<typeof ScreenplayFormatSchema>;

export interface ExistingSceneRef {
  sceneId: string;
  sceneNumber: string;
}

/**
 * Canonicalizes scenes into Production OS `p1-runtime.ts` exact property order
 * so SHA-256 hashing is independent of incoming JS object key order while remaining
 * byte-for-byte identical to Production OS `computeScenesHash`.
 */
export function canonicalizeScenesForHash(
  scenes: readonly ScriptSceneRecord[],
): ScriptSceneRecord[] {
  return scenes.map((sc) => ({
    sceneId: sc.sceneId,
    sceneNumber: sc.sceneNumber,
    heading: sc.heading,
    location: sc.location,
    timeOfDay: sc.timeOfDay,
    characters: [...sc.characters],
    blocks: sc.blocks.map((b) => ({
      type: b.type,
      text: b.text,
    })),
  }));
}

/**
 * Computes the exact SHA-256 contentHash used by marionette-production-os
 * (`apps/web/src/lib/server/p1-runtime.ts` computeScenesHash), independent of JS object key order.
 */
export function computeScenesHash(scenes: readonly ScriptSceneRecord[]): string {
  const canonical = canonicalizeScenesForHash(scenes);
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * Computes SHA-256 hex digest for raw source bytes or UTF-8 string (`sourceSha256`).
 */
export function computeBytesSha256(source: Uint8Array | string): string {
  return createHash("sha256").update(source).digest("hex");
}

export function extractCharactersFromBlocks(
  blocks: readonly ScriptBlock[],
): string[] {
  const seen = new Set<string>();
  const characters: string[] = [];
  for (const block of blocks) {
    if (block.type !== "Character") continue;
    const name = block.text.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    characters.push(name);
  }
  return characters;
}

export function parseHeadingLocationAndTime(heading: string): {
  location: string;
  timeOfDay: string;
  timestamp: string;
} {
  let cleaned = heading
    .replace(/^#{1,4}\s*/u, "")
    .replace(/^\*\*|\*\*$/gu, "")
    .replace(/^S#\s*[0-9]+[A-Za-z]?\.?\s*/iu, "")
    .trim();

  // Strip trailing Fountain scene number marker e.g. `#12A#`
  cleaned = cleaned.replace(/\s*#[0-9A-Za-z.-]+#\s*$/u, "").trim();

  let timestamp = "";
  const tsMatch = cleaned.match(
    /\(([^)]*(?:UTC|KST|EDT|CET|AKDT|CST|GMT|D[+-]\d|D-DAY|\d{2}:\d{2})[^)]*)\)\s*$/iu,
  );
  if (tsMatch?.[1] && tsMatch.index !== undefined) {
    timestamp = tsMatch[1].trim();
    cleaned = cleaned.slice(0, tsMatch.index).trim();
  }

  for (const separator of [" - ", " – "]) {
    const idx = cleaned.lastIndexOf(separator);
    if (idx !== -1) {
      return {
        location: cleaned.slice(0, idx).trim(),
        timeOfDay: cleaned.slice(idx + separator.length).trim(),
        timestamp,
      };
    }
  }

  const slashIdx = cleaned.lastIndexOf("/");
  if (slashIdx !== -1) {
    return {
      location: cleaned.slice(0, slashIdx).trim(),
      timeOfDay: cleaned.slice(slashIdx + 1).trim(),
      timestamp,
    };
  }

  return {
    location: cleaned,
    timeOfDay: "",
    timestamp,
  };
}

/**
 * Formats a scene number token matching Production OS `fdx.ts` convention:
 * pure numeric tokens are 3-digit padded (`S001`), alphanumeric revision tokens keep uppercase (`S12A`).
 */
export function normalizeSceneNumberToken(
  rawToken: string | undefined,
  fallbackIndex: number,
): string {
  const trimmed = rawToken?.trim();
  if (!trimmed) {
    return `S${String(fallbackIndex).padStart(3, "0")}`;
  }
  const sHash = trimmed.match(/^S#?\s*(\d+)([A-Za-z]?)$/i);
  if (sHash?.[1]) {
    const digits = sHash[1];
    const suffix = (sHash[2] ?? "").toUpperCase();
    return suffix ? `S${digits}${suffix}` : `S${digits.padStart(3, "0")}`;
  }
  const bareNum = trimmed.match(/^(\d+)([A-Za-z]?)$/);
  if (bareNum?.[1]) {
    const digits = bareNum[1];
    const suffix = (bareNum[2] ?? "").toUpperCase();
    return suffix ? `S${digits}${suffix}` : `S${digits.padStart(3, "0")}`;
  }
  return trimmed.toUpperCase();
}

/**
 * Canonical lookup key for matching existing vs incoming scene numbers regardless of zero-padding
 * (`S#12A`, `S12A`, `S012A` all normalize to `S12A`; `S#1`, `S001`, `1` all normalize to `S1`).
 */
export function canonicalSceneNumberMatchKey(rawToken: string): string {
  const trimmed = rawToken.trim();
  const match = trimmed.match(/^(?:S#?\s*)?0*(\d+)([A-Za-z]?)$/i);
  if (match?.[1]) {
    const num = String(Number.parseInt(match[1], 10));
    const suffix = (match[2] ?? "").toUpperCase();
    return `S${num}${suffix}`;
  }
  return trimmed.toUpperCase();
}

function generateSceneId(projectId: string): string {
  const code = projectId.replace(/^PRJ_/, "");
  return `SCN_${code}_${randomBytes(4).toString("hex").toUpperCase()}`;
}

/**
 * Normalizes parsed or submitted scenes into Production OS `ScriptSceneRecord[]`
 * while preserving persistent `sceneId` values:
 *   Pass 1: Pre-reserve all explicit `sceneId`s across the entire input (rejecting duplicates).
 *   Pass 2: Match remaining scenes against `existingScenes` using identical canonical sceneNumber keys,
 *           rejecting ambiguous normalization collisions in `existingScenes`.
 */
export function normalizeScenesWithPersistentIds(
  projectId: string,
  scenes: readonly ScriptSceneInput[],
  existingScenes: readonly ExistingSceneRef[] = [],
): ScriptSceneRecord[] {
  const projectParse = ProjectIdSchema.safeParse(projectId);
  if (!projectParse.success) {
    throw new EngineError("INVALID_INPUT", "Invalid canonical projectId");
  }
  if (scenes.length < 1) {
    throw new EngineError("INVALID_INPUT", "At least one script scene is required");
  }
  if (scenes.length > ENGINE_LIMITS.MAX_SCENES) {
    throw new EngineError(
      "INVALID_INPUT",
      `Scene count exceeds engine limit (${ENGINE_LIMITS.MAX_SCENES})`,
    );
  }

  // Build canonical existing map with explicit collision detection
  const existingByCanonicalKey = new Map<string, string>();
  for (const existing of existingScenes) {
    const id = existing.sceneId.trim();
    const rawNum = existing.sceneNumber.trim();
    if (!rawNum || !id) continue;
    if (!SceneIdSchema.safeParse(id).success) {
      throw new EngineError(
        "INVALID_INPUT",
        "Invalid canonical sceneId in existingScenes reference",
      );
    }
    const key = canonicalSceneNumberMatchKey(rawNum);
    const prev = existingByCanonicalKey.get(key);
    if (prev && prev !== id) {
      throw new EngineError(
        "INVALID_INPUT",
        `Ambiguous existing sceneNumber normalization collision for key ${key}`,
      );
    }
    existingByCanonicalKey.set(key, id);
  }

  // Pass 1: Pre-reserve all explicit sceneIds across the entire input
  const claimedIds = new Set<string>();
  const resolvedExplicitIds = new Map<number, string>();
  for (let index = 0; index < scenes.length; index += 1) {
    const scene = scenes[index]!;
    const explicitId = scene.sceneId?.trim() ?? "";
    if (!explicitId) continue;
    if (!SceneIdSchema.safeParse(explicitId).success) {
      throw new EngineError(
        "INVALID_INPUT",
        `Invalid canonical sceneId at scene index ${index}`,
      );
    }
    if (claimedIds.has(explicitId)) {
      throw new EngineError("INVALID_INPUT", `Duplicate sceneId ${explicitId}`);
    }
    claimedIds.add(explicitId);
    resolvedExplicitIds.set(index, explicitId);
  }

  // Pass 2: Normalize scenes and resolve non-explicit sceneIds without stealing pre-reserved IDs
  return scenes.map((scene: ScriptSceneInput, index: number): ScriptSceneRecord => {
    const sceneNumber = normalizeSceneNumberToken(scene.sceneNumber, index + 1);
    const heading = scene.heading.trim() || `S#${index + 1}. 무제`;
    if (heading.length > ENGINE_LIMITS.MAX_HEADING_CHARS) {
      throw new EngineError(
        "INVALID_INPUT",
        `Scene heading exceeds engine limit (${ENGINE_LIMITS.MAX_HEADING_CHARS} chars)`,
      );
    }

    let sceneId = resolvedExplicitIds.get(index);
    if (!sceneId) {
      const matchKey = canonicalSceneNumberMatchKey(sceneNumber);
      const matchedExisting = existingByCanonicalKey.get(matchKey);
      if (matchedExisting && !claimedIds.has(matchedExisting)) {
        sceneId = matchedExisting;
      } else {
        sceneId = generateSceneId(projectId);
        while (claimedIds.has(sceneId)) {
          sceneId = generateSceneId(projectId);
        }
      }
      claimedIds.add(sceneId);
    }

    const parsedMeta = parseHeadingLocationAndTime(heading);
    const location = scene.location?.trim() || parsedMeta.location;
    const timeOfDay = scene.timeOfDay?.trim() || parsedMeta.timeOfDay;

    const blocks: ScriptBlock[] = scene.blocks.map((block, blockIdx) => {
      const parsedBlock = ScriptBlockSchema.safeParse(block);
      if (!parsedBlock.success) {
        throw new EngineError(
          "INVALID_INPUT",
          `Invalid script block at scene ${index}, block ${blockIdx}`,
        );
      }
      return parsedBlock.data;
    });

    const characters =
      scene.characters && scene.characters.length > 0
        ? Array.from(
            new Set(scene.characters.map((c) => c.trim()).filter(Boolean)),
          )
        : extractCharactersFromBlocks(blocks);

    const record: ScriptSceneRecord = {
      sceneId,
      sceneNumber,
      heading,
      location,
      timeOfDay,
      characters,
      blocks,
    };

    // Enforce the exact same Zod contract used by analyzeScript so parser output never fails downstream analysis
    const validated = ScriptSceneRecordSchema.safeParse(record);
    if (!validated.success) {
      throw new EngineError(
        "INVALID_INPUT",
        `Normalized scene at index ${index} violates engine contract limits`,
        { issueCount: validated.error.issues.length },
      );
    }
    return validated.data;
  });
}
