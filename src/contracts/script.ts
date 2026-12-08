import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { EngineError } from "./errors.js";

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
  text: z.string(),
});

export type ScriptBlock = z.infer<typeof ScriptBlockSchema>;

export const ScriptSceneInputSchema = z.object({
  sceneId: z.string().trim().min(1).max(64).optional(),
  sceneNumber: z.string().trim().min(1).max(32),
  heading: z.string().trim().min(1).max(240),
  location: z.string().trim().max(200).optional(),
  timeOfDay: z.string().trim().max(80).optional(),
  characters: z.array(z.string().trim().min(1).max(80)).optional(),
  blocks: z.array(ScriptBlockSchema),
});

export type ScriptSceneInput = z.infer<typeof ScriptSceneInputSchema>;

export const ScriptSceneRecordSchema = z.object({
  sceneId: SceneIdSchema,
  sceneNumber: z.string().trim().min(1).max(32),
  heading: z.string().trim().min(1).max(240),
  location: z.string().trim().max(200),
  timeOfDay: z.string().trim().max(80),
  characters: z.array(z.string().trim().min(1).max(80)),
  blocks: z.array(ScriptBlockSchema),
});

export type ScriptSceneRecord = z.infer<typeof ScriptSceneRecordSchema>;

export const ScriptVersionRecordSchema = z.object({
  id: z.string().trim().min(1).max(80),
  projectId: ProjectIdSchema,
  versionNumber: z.number().int().positive(),
  title: z.string().trim().min(1).max(200),
  contentHash: Sha256HexSchema,
  status: z.enum(["draft", "approved"]),
  scenes: z.array(ScriptSceneRecordSchema).min(1),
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
 * Computes the exact SHA-256 contentHash used by marionette-production-os
 * (`apps/web/src/lib/server/p1-runtime.ts` computeScenesHash).
 */
export function computeScenesHash(scenes: readonly ScriptSceneRecord[]): string {
  return createHash("sha256").update(JSON.stringify(scenes)).digest("hex");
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
    const num = sHash[1].padStart(3, "0");
    const suffix = (sHash[2] ?? "").toUpperCase();
    return `S${num}${suffix}`;
  }
  const bareNum = trimmed.match(/^(\d+)([A-Za-z]?)$/);
  if (bareNum?.[1]) {
    const num = bareNum[1].padStart(3, "0");
    const suffix = (bareNum[2] ?? "").toUpperCase();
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
 * while preserving persistent `sceneId` values (explicit ID first, then existing sceneNumber match).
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

  const existingByNumber = new Map<string, string>();
  for (const existing of existingScenes) {
    const key = existing.sceneNumber.trim().toUpperCase();
    const id = existing.sceneId.trim();
    if (key && id) {
      existingByNumber.set(key, id);
    }
  }

  const claimedIds = new Set<string>();

  return scenes.map((scene: ScriptSceneInput, index: number): ScriptSceneRecord => {
    const sceneNumber = normalizeSceneNumberToken(scene.sceneNumber, index + 1);
    const heading = scene.heading.trim() || `S#${index + 1}. 무제`;
    const explicitId = scene.sceneId?.trim() ?? "";

    let sceneId: string;
    if (explicitId) {
      if (!SceneIdSchema.safeParse(explicitId).success) {
        throw new EngineError(
          "INVALID_INPUT",
          `Invalid canonical sceneId at scene index ${index}`,
        );
      }
      if (claimedIds.has(explicitId)) {
        throw new EngineError(
          "INVALID_INPUT",
          `Duplicate sceneId ${explicitId}`,
        );
      }
      sceneId = explicitId;
    } else {
      const matchedExisting = existingByNumber.get(sceneNumber.toUpperCase());
      if (
        matchedExisting &&
        !claimedIds.has(matchedExisting) &&
        SceneIdSchema.safeParse(matchedExisting).success
      ) {
        sceneId = matchedExisting;
      } else {
        sceneId = generateSceneId(projectId);
        while (claimedIds.has(sceneId)) {
          sceneId = generateSceneId(projectId);
        }
      }
    }
    claimedIds.add(sceneId);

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

    return {
      sceneId,
      sceneNumber,
      heading,
      location,
      timeOfDay,
      characters,
      blocks,
    };
  });
}
