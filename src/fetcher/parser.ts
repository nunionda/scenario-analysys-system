import { EngineError } from "../contracts/errors.js";
import {
  computeBytesSha256,
  computeScenesHash,
  ENGINE_LIMITS,
  normalizeSceneNumberToken,
  normalizeScenesWithPersistentIds,
  parseHeadingLocationAndTime,
  type ExistingSceneRef,
  type ScreenplayFormat,
  type ScriptBlock,
  type ScriptSceneInput,
  type ScriptSceneRecord,
} from "../contracts/script.js";
import { fdxDocumentToSceneInputs, importFdx } from "./fdxParser.js";

/**
 * Legacy flat Fountain element shape retained for backward compatibility.
 */
export interface ScriptElement {
  type:
    | "scene_heading"
    | "character"
    | "dialogue"
    | "action"
    | "transition"
    | "parenthetical";
  text: string;
  metadata?: {
    setting?: string;
    location?: string;
    time?: string;
    sceneNumber?: string;
  };
}

export interface ParsedScreenplayResult {
  format: Exclude<ScreenplayFormat, "pdf">;
  title: string;
  scenes: ScriptSceneRecord[];
  contentHash: string;
  sourceSha256: string;
  dramatisPersonae: string[];
  parseWarnings: string[];
}

export interface ParseScreenplayOptions {
  projectId: string;
  title?: string;
  format?: Exclude<ScreenplayFormat, "pdf">;
  existingScenes?: readonly ExistingSceneRef[];
}

// Supports both `S#12A. 방` (with space) and `S#12A.방` (no space after dot)
const HEADING_SCENE_RE = /^\s*#{1,4}\s*S#\s*(\d+[A-Za-z]?)(?:\.\s*|\s+)(.+)$/u;
const INDENT_SCENE_RE =
  /^\s*(?:\*\*)?S#\s*(\d+[A-Za-z]?)(?:\.\s*|\s+)(.+?)(?:\*\*)?\s*$/u;
const FOUNTAIN_SCENE_RE =
  /^\s*(INT\.\/EXT\.|EXT\.\/INT\.|INT\.|EXT\.|I\/E\.?|EST\.)\s+(.+)$/i;
const FORCED_FOUNTAIN_SCENE_RE = /^\s*\.([^.\s].*)$/u;
const FORCED_FOUNTAIN_SPEAKER_RE = /^\s*@(\S.*)$/u;
const FOUNTAIN_SCENE_NUM_SUFFIX_RE = /\s*#([0-9A-Za-z.-]+)#\s*$/u;

const INDENT_SPEAKER_RE =
  /^\s{14,}([^\s([#>*\-][^(]{0,60}?)(?:\s*\([^)]{0,40}\))?\s*$/u;
const INDENT_PAREN_RE = /^\s{10,}\(([^)]{1,120})\)\s*$/u;
const INDENT_DLG_RE = /^\s{4,13}(\S.*)$/u;

const INLINE_BOLD_DLG_RE =
  /^\s*\*\*([^*\n(]{1,28}?)(?:\s*\([^)]{0,40}\))?\*\*\s*[:：]\s*(.+)$/u;
const STANDALONE_BOLD_SP_RE =
  /^\s*\*\*([^*\n(]{1,28}?)(?:\s*\([^)]{0,40}\))?\*\*\s*$/u;
const INLINE_COLON_QUOTED_RE =
  /^\s*([가-힣A-Za-z0-9_ .]{1,22}?)(?:\s*\([^)]{0,40}\))?\s*[:：]\s*[“"](.+)[”"]\s*$/u;

const FOUNTAIN_TRANSITION_RE =
  /^\s*(?:FADE IN:|FADE OUT\.?|FADE TO BLACK\.?|CUT TO:|SMASH CUT TO:|DISSOLVE TO:|MATCH CUT TO:|INTERCUT.*|THE END\.?)\s*$/;
const FOUNTAIN_PAREN_RE = /^\s*\(([^)]{1,160})\)\s*$/u;

function assertLineLengthLimits(lines: readonly string[]): void {
  for (let i = 0; i < lines.length; i += 1) {
    if ((lines[i]?.length ?? 0) > ENGINE_LIMITS.MAX_LINE_LENGTH) {
      throw new EngineError(
        "INVALID_INPUT",
        `Screenplay line ${i + 1} exceeds maximum supported length (${ENGINE_LIMITS.MAX_LINE_LENGTH} chars)`,
      );
    }
  }
}

function stripFountainSceneNumber(rawHeading: string): {
  heading: string;
  sceneNumber?: string;
} {
  const m = FOUNTAIN_SCENE_NUM_SUFFIX_RE.exec(rawHeading);
  if (m?.[1] && m.index !== undefined) {
    return {
      heading: rawHeading.slice(0, m.index).trim(),
      sceneNumber: m[1].trim(),
    };
  }
  return { heading: rawHeading.trim() };
}

function isAsciiUppercaseSpeaker(line: string): boolean {
  const s = line.trim();
  if (!s || s.length > 42) return false;
  if (FOUNTAIN_TRANSITION_RE.test(s) || FOUNTAIN_SCENE_RE.test(s)) return false;
  if (s.startsWith("(") || s.startsWith("[") || s.startsWith(">")) return false;
  if (/[가-힣]/.test(s)) return false;
  const core = s.replace(/\s*\([^)]{0,40}\)\s*$/, "").trim();
  if (!core || core.endsWith(":")) return false;
  if (core.endsWith(".") && core.split(/\s+/).length > 3) return false;
  const asciiLetters = core.match(/[A-Za-z]/g);
  if (!asciiLetters || asciiLetters.length < 2) return false;
  return asciiLetters.every((ch) => ch === ch.toUpperCase());
}

/**
 * Backward-compatible Fountain parser with Hangul-safe speaker detection,
 * forced scene headings (`.HEADING`), forced speakers (`@Speaker`), `#12A#` scene numbers,
 * and explicit line-length validation.
 */
export function parseFountain(script: string): ScriptElement[] {
  const lines = script.split(/\r?\n/);
  assertLineLengthLimits(lines);
  const elements: ScriptElement[] = [];

  let currentCharacter = "";

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (line === "") {
      currentCharacter = "";
      continue;
    }

    const forcedHeading = FORCED_FOUNTAIN_SCENE_RE.exec(line);
    if (FOUNTAIN_SCENE_RE.test(line) || forcedHeading?.[1]) {
      const rawText = forcedHeading?.[1] ? forcedHeading[1].trim() : line;
      const { heading: text, sceneNumber } = stripFountainSceneNumber(rawText);
      let setting = "";
      let location = "";
      let time = "";

      const match = text.match(
        /^(INT\.\/EXT\.|EXT\.\/INT\.|INT\.|EXT\.|INT|EXT|EST\.?|I\/E\.?)\s+(.*?)(?:\s*[-–]\s*(.*))?$/i,
      );
      if (match) {
        setting = match[1]?.trim() ?? "";
        location = match[2]?.trim() ?? "";
        time = match[3]?.trim() ?? "";
      } else {
        const parsed = parseHeadingLocationAndTime(text);
        location = parsed.location;
        time = parsed.timeOfDay;
      }

      elements.push({
        type: "scene_heading",
        text,
        metadata: {
          setting,
          location,
          time,
          ...(sceneNumber ? { sceneNumber } : {}),
        },
      });
      currentCharacter = "";
    } else if (
      FOUNTAIN_TRANSITION_RE.test(line) ||
      (isAsciiUppercaseSpeaker(line.replace(/TO:$/, "")) && line.endsWith("TO:"))
    ) {
      elements.push({ type: "transition", text: line });
      currentCharacter = "";
    } else if (
      line.startsWith("(") &&
      line.endsWith(")") &&
      currentCharacter !== ""
    ) {
      elements.push({ type: "parenthetical", text: line });
    } else if (FORCED_FOUNTAIN_SPEAKER_RE.test(line)) {
      const speaker = line.replace(/^@/, "").trim();
      elements.push({ type: "character", text: speaker });
      currentCharacter = speaker;
    } else if (isAsciiUppercaseSpeaker(line)) {
      elements.push({ type: "character", text: line });
      currentCharacter = line;
    } else if (currentCharacter !== "") {
      elements.push({ type: "dialogue", text: line });
    } else {
      elements.push({ type: "action", text: line });
    }
  }

  return elements;
}

export function detectScreenplayFormat(
  text: string,
): Exclude<ScreenplayFormat, "pdf"> | "unknown" {
  if (text.includes("<FinalDraft") && text.includes("<Content")) {
    return "fdx";
  }
  const lines = text.split(/\r?\n/);
  assertLineLengthLimits(lines);

  let headingCount = 0;
  let indentCount = 0;
  let fountainCount = 0;

  for (const line of lines) {
    if (HEADING_SCENE_RE.test(line)) headingCount += 1;
    else if (INDENT_SCENE_RE.test(line)) indentCount += 1;
    else if (FOUNTAIN_SCENE_RE.test(line) || FORCED_FOUNTAIN_SCENE_RE.test(line))
      fountainCount += 1;
  }

  if (headingCount > 0) return "chungmuro_heading";
  if (indentCount > 0) return "chungmuro_indent";
  if (fountainCount > 0) return "fountain";
  return "unknown";
}

function extractDramatisPersonae(headerLines: readonly string[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  let inBlock = false;

  for (const raw of headerLines) {
    const s = raw.trim();
    if (/^\[?(?:주요\s*)?등장인물/u.test(s)) {
      inBlock = true;
      continue;
    }
    if (
      inBlock &&
      (s.startsWith("---") ||
        s.startsWith("[법적") ||
        s.startsWith("[시퀀스") ||
        s.startsWith("[로그라인"))
    ) {
      break;
    }
    if (!inBlock || !s.startsWith("-")) continue;

    const body = s.replace(/^-+\s*/, "").trim();
    const headPart = body.split(/\s*[:：]\s*/u)[0] ?? "";
    const entries = headPart
      .split("/")
      .map((e) => e.trim())
      .filter(Boolean);

    for (const entry of entries) {
      const cleaned = entry.replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (cleaned && cleaned.length <= 40 && !seen.has(cleaned)) {
        seen.add(cleaned);
        names.push(cleaned);
      }
    }
  }

  return names;
}

function cleanSpeakerName(raw: string): string {
  return raw
    .replace(/^@/, "")
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/\*+/g, "")
    .trim();
}

function parseChungmuroBodyBlocks(
  lines: readonly string[],
  isHeadingFormat: boolean,
): ScriptBlock[] {
  const blocks: ScriptBlock[] = [];
  let activeSpeaker = false;
  let boldSpeakerPending = false;

  for (const ln of lines) {
    // PDF page-break sentinel (`\f`) does not reset Chungmuro speaker state so indented dialogue
    // continuing across pages stays attached while unindented Action or new indented speakers reset naturally.
    if (ln === "\f") {
      continue;
    }
    const s = ln.trim();
    if (!s) {
      activeSpeaker = false;
      boldSpeakerPending = false;
      continue;
    }

    const boldInline = INLINE_BOLD_DLG_RE.exec(ln);
    if (boldInline?.[1] && boldInline[2]) {
      const sp = cleanSpeakerName(boldInline[1]);
      const dlg = boldInline[2].trim().replace(/^[“"]+|[”"]+$/g, "");
      if (sp) {
        blocks.push({ type: "Character", text: sp });
        blocks.push({ type: "Dialogue", text: dlg });
      }
      activeSpeaker = false;
      boldSpeakerPending = false;
      continue;
    }

    if (isHeadingFormat) {
      const colonQuoted = INLINE_COLON_QUOTED_RE.exec(ln);
      if (
        colonQuoted?.[1] &&
        colonQuoted[2] &&
        !s.startsWith("[") &&
        !s.startsWith(">>>")
      ) {
        const sp = cleanSpeakerName(colonQuoted[1]);
        if (sp) {
          blocks.push({ type: "Character", text: sp });
          blocks.push({ type: "Dialogue", text: colonQuoted[2].trim() });
        }
        activeSpeaker = false;
        boldSpeakerPending = false;
        continue;
      }

      const boldStandalone = STANDALONE_BOLD_SP_RE.exec(ln);
      if (boldStandalone?.[1]) {
        const sp = cleanSpeakerName(boldStandalone[1]);
        if (sp) {
          blocks.push({ type: "Character", text: sp });
          activeSpeaker = true;
          boldSpeakerPending = true;
          continue;
        }
      }
    }

    const indentSpeaker = INDENT_SPEAKER_RE.exec(ln);
    if (
      indentSpeaker?.[1] &&
      !s.startsWith("(") &&
      !s.startsWith("[") &&
      !s.startsWith(">>>") &&
      !s.startsWith("자막.")
    ) {
      const sp = cleanSpeakerName(indentSpeaker[1]);
      if (sp) {
        blocks.push({ type: "Character", text: sp });
        activeSpeaker = true;
        boldSpeakerPending = false;
        continue;
      }
    }

    if (
      activeSpeaker &&
      (INDENT_PAREN_RE.test(ln) ||
        (boldSpeakerPending && FOUNTAIN_PAREN_RE.test(s)))
    ) {
      blocks.push({
        type: "Parenthetical",
        text: s.replace(/^\(|\)$/g, "").trim(),
      });
      continue;
    }

    if (activeSpeaker && (INDENT_DLG_RE.test(ln) || boldSpeakerPending)) {
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === "Dialogue") {
        prev.text = `${prev.text} ${s}`.trim();
      } else {
        blocks.push({ type: "Dialogue", text: s });
      }
      continue;
    }

    activeSpeaker = false;
    boldSpeakerPending = false;
    blocks.push({ type: "Action", text: s });
  }

  return blocks;
}

function parseFountainBodyBlocks(
  lines: readonly string[],
  warnings: string[],
): ScriptBlock[] {
  const blocks: ScriptBlock[] = [];
  let activeSpeaker = false;
  let prevBlank = true;
  let atPageBreak = false;

  for (const ln of lines) {
    // PDF page-break sentinel: allow a new Fountain speaker at top of the next page to start
    // a fresh Character block, while non-speaker text continues the active speaker's dialogue.
    if (ln === "\f") {
      atPageBreak = true;
      continue;
    }
    const s = ln.trim();
    if (!s) {
      activeSpeaker = false;
      prevBlank = true;
      atPageBreak = false;
      continue;
    }

    if (FOUNTAIN_TRANSITION_RE.test(s)) {
      warnings.push(`Transition normalized as Action block: ${s}`);
      blocks.push({ type: "Action", text: s });
      activeSpeaker = false;
      prevBlank = false;
      atPageBreak = false;
      continue;
    }

    const forcedSp = FORCED_FOUNTAIN_SPEAKER_RE.exec(ln);
    const isSpeakerCandidate =
      Boolean(forcedSp?.[1]) || isAsciiUppercaseSpeaker(ln);

    if ((!activeSpeaker && prevBlank && isSpeakerCandidate) || (atPageBreak && isSpeakerCandidate)) {
      const sp = cleanSpeakerName(forcedSp?.[1] ?? s);
      if (sp) {
        blocks.push({ type: "Character", text: sp });
        activeSpeaker = true;
        prevBlank = false;
        atPageBreak = false;
        continue;
      }
    }

    if (activeSpeaker && FOUNTAIN_PAREN_RE.test(s)) {
      blocks.push({
        type: "Parenthetical",
        text: s.replace(/^\(|\)$/g, "").trim(),
      });
      prevBlank = false;
      atPageBreak = false;
      continue;
    }

    if (activeSpeaker) {
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === "Dialogue") {
        prev.text = `${prev.text} ${s}`.trim();
      } else {
        blocks.push({ type: "Dialogue", text: s });
      }
      prevBlank = false;
      atPageBreak = false;
      continue;
    }

    blocks.push({ type: "Action", text: s });
    prevBlank = false;
    atPageBreak = false;
  }

  return blocks;
}

/**
 * Multi-format screenplay parser producing Production OS compatible
 * `ScriptSceneRecord[]` with persistent `sceneId` and SHA-256 hashes.
 */
export function parseScreenplayToScenes(
  text: string,
  options: ParseScreenplayOptions,
): ParsedScreenplayResult {
  if (typeof text !== "string" || text.trim().length === 0) {
    throw new EngineError("INVALID_INPUT", "Screenplay text must be non-empty");
  }

  const sourceSha256 = computeBytesSha256(text);
  const detected = options.format ?? detectScreenplayFormat(text);
  if (detected === "unknown") {
    throw new EngineError(
      "PARSE_FAILED",
      "Unable to detect supported screenplay format (FDX, Chungmuro heading/indent, Fountain)",
    );
  }

  const parseWarnings: string[] = [];

  if (detected === "fdx") {
    const fdxDoc = importFdx(text);
    const title = options.title?.trim() || fdxDoc.title;
    if (title.length > 500) {
      throw new EngineError(
        "INVALID_INPUT",
        "Screenplay title exceeds maximum supported length (500 chars)",
      );
    }
    const sceneInputs = fdxDocumentToSceneInputs(fdxDoc);
    const scenes = normalizeScenesWithPersistentIds(
      options.projectId,
      sceneInputs,
      options.existingScenes,
    );
    return {
      format: "fdx",
      title,
      scenes,
      contentHash: computeScenesHash(scenes),
      sourceSha256,
      dramatisPersonae: [],
      parseWarnings,
    };
  }

  const lines = text.split(/\r?\n/);
  assertLineLengthLimits(lines);

  const headerLines: string[] = [];
  const rawScenes: Array<{
    sceneNumber: string;
    heading: string;
    lines: string[];
  }> = [];

  let current: { sceneNumber: string; heading: string; lines: string[] } | null =
    null;
  let fountainSeq = 0;

  for (const ln of lines) {
    if (detected === "chungmuro_heading") {
      const m = HEADING_SCENE_RE.exec(ln) ?? INDENT_SCENE_RE.exec(ln);
      if (m?.[1] && m[2]) {
        if (current) rawScenes.push(current);
        current = {
          sceneNumber: normalizeSceneNumberToken(m[1], rawScenes.length + 1),
          heading: `S#${m[1]}. ${m[2].trim()}`,
          lines: [],
        };
        continue;
      }
    } else if (detected === "chungmuro_indent") {
      const m = INDENT_SCENE_RE.exec(ln);
      if (m?.[1] && m[2]) {
        if (current) rawScenes.push(current);
        current = {
          sceneNumber: normalizeSceneNumberToken(m[1], rawScenes.length + 1),
          heading: `S#${m[1]}. ${m[2].trim()}`,
          lines: [],
        };
        continue;
      }
    } else {
      const m = FOUNTAIN_SCENE_RE.exec(ln);
      const forced = FORCED_FOUNTAIN_SCENE_RE.exec(ln);
      if (m?.[1] && m[2]) {
        if (current) rawScenes.push(current);
        fountainSeq += 1;
        const { heading: strippedRest, sceneNumber: explicitNum } =
          stripFountainSceneNumber(m[2]);
        current = {
          sceneNumber: explicitNum
            ? normalizeSceneNumberToken(explicitNum, fountainSeq)
            : `S${String(fountainSeq).padStart(3, "0")}`,
          heading: `${m[1].toUpperCase()} ${strippedRest}`,
          lines: [],
        };
        continue;
      }
      if (forced?.[1]) {
        if (current) rawScenes.push(current);
        fountainSeq += 1;
        const { heading: strippedHeading, sceneNumber: explicitNum } =
          stripFountainSceneNumber(forced[1]);
        current = {
          sceneNumber: explicitNum
            ? normalizeSceneNumberToken(explicitNum, fountainSeq)
            : `S${String(fountainSeq).padStart(3, "0")}`,
          heading: strippedHeading,
          lines: [],
        };
        continue;
      }
    }

    if (current) {
      current.lines.push(ln);
    } else {
      headerLines.push(ln);
    }
  }

  if (current) {
    rawScenes.push(current);
  }

  if (rawScenes.length === 0) {
    throw new EngineError(
      "PARSE_FAILED",
      "No scenes detected in screenplay input",
    );
  }

  const dramatisPersonae = extractDramatisPersonae(headerLines);

  const sceneInputs: ScriptSceneInput[] = rawScenes.map((sc) => {
    const meta = parseHeadingLocationAndTime(sc.heading);
    const blocks =
      detected === "fountain"
        ? parseFountainBodyBlocks(sc.lines, parseWarnings)
        : parseChungmuroBodyBlocks(sc.lines, detected === "chungmuro_heading");

    return {
      sceneNumber: sc.sceneNumber,
      heading: sc.heading,
      location: meta.location,
      timeOfDay: meta.timeOfDay,
      blocks,
    };
  });

  const title = options.title?.trim() || "제목 없는 시나리오";
  if (title.length > 500) {
    throw new EngineError(
      "INVALID_INPUT",
      "Screenplay title exceeds maximum supported length (500 chars)",
    );
  }

  const scenes = normalizeScenesWithPersistentIds(
    options.projectId,
    sceneInputs,
    options.existingScenes,
  );

  return {
    format: detected,
    title,
    scenes,
    contentHash: computeScenesHash(scenes),
    sourceSha256,
    dramatisPersonae,
    parseWarnings,
  };
}
