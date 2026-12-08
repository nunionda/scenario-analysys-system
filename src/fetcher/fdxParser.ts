import { EngineError } from "../contracts/errors.js";
import {
  normalizeSceneNumberToken,
  type ScriptBlock,
  type ScriptBlockType,
  type ScriptSceneInput,
} from "../contracts/script.js";

export interface FdxScene {
  sceneId?: string;
  sceneNumber: string;
  heading: string;
  blocks: ScriptBlock[];
}

export interface FdxDocument {
  title: string;
  scenes: FdxScene[];
}

export const MAX_FDX_BYTES = 10 * 1024 * 1024; // 10 MiB
const DEFAULT_TITLE = "제목 없는 시나리오";

const VALID_BLOCK_TYPES = new Set<ScriptBlockType>([
  "Action",
  "Character",
  "Dialogue",
  "Parenthetical",
]);

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(value: string): string {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (match, entity: string) => {
      if (entity === "amp") return "&";
      if (entity === "lt") return "<";
      if (entity === "gt") return ">";
      if (entity === "quot") return '"';
      if (entity === "apos") return "'";
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const code = Number.parseInt(entity.slice(2), 16);
        if (Number.isSafeInteger(code) && code >= 0 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
        return match;
      }
      if (entity.startsWith("#")) {
        const code = Number.parseInt(entity.slice(1), 10);
        if (Number.isSafeInteger(code) && code >= 0 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
        return match;
      }
      return match;
    },
  );
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(rawAttrs)) !== null) {
    const key = match[1];
    if (!key) continue;
    const rawVal = match[2] ?? match[3] ?? "";
    attrs[key] = unescapeXml(rawVal);
  }
  return attrs;
}

function extractParagraphText(innerXml: string): string {
  const textParts: string[] = [];
  const textRegex = /<Text(?:\s[^>]*)?>([\s\S]*?)<\/Text>/gi;
  let match: RegExpExecArray | null;
  while ((match = textRegex.exec(innerXml)) !== null) {
    textParts.push(unescapeXml(match[1] ?? ""));
  }
  if (textParts.length > 0) {
    return textParts.join("");
  }
  return unescapeXml(innerXml.replace(/<[^>]+>/g, "")).trim();
}

function deriveSceneNumber(
  rawNumber: string | undefined,
  heading: string,
  nextIndex: number,
): string {
  if (rawNumber?.trim()) {
    return normalizeSceneNumberToken(rawNumber, nextIndex);
  }
  const koreanMatch = heading.match(/S#\s*(\d+[A-Za-z]?)/i);
  if (koreanMatch?.[1]) {
    return normalizeSceneNumberToken(koreanMatch[1], nextIndex);
  }
  return `S${String(nextIndex).padStart(3, "0")}`;
}

export function exportFdx(doc: FdxDocument): string {
  const title = doc.title.trim() || DEFAULT_TITLE;
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<FinalDraft DocumentType="Script" Template="No" Version="5">',
    "  <TitlePage>",
    "    <Content>",
    '      <Paragraph Type="Title">',
    `        <Text>${escapeXml(title)}</Text>`,
    "      </Paragraph>",
    "    </Content>",
    "  </TitlePage>",
    "  <Content>",
  ];

  for (const scene of doc.scenes) {
    const numberAttr = ` Number="${escapeXml(scene.sceneNumber)}"`;
    const sceneIdAttr = scene.sceneId?.trim()
      ? ` SceneId="${escapeXml(scene.sceneId.trim())}"`
      : "";
    lines.push(
      `    <Paragraph Type="Scene Heading"${numberAttr}${sceneIdAttr}>`,
    );
    lines.push(`      <Text>${escapeXml(scene.heading)}</Text>`);
    lines.push("    </Paragraph>");

    for (const block of scene.blocks) {
      lines.push(`    <Paragraph Type="${escapeXml(block.type)}">`);
      lines.push(`      <Text>${escapeXml(block.text)}</Text>`);
      lines.push("    </Paragraph>");
    }
  }

  lines.push("  </Content>");
  lines.push("</FinalDraft>");
  return `${lines.join("\n")}\n`;
}

export function importFdx(xml: string): FdxDocument {
  if (typeof xml !== "string" || xml.trim().length === 0) {
    throw new EngineError("INVALID_INPUT", "Invalid FDX XML: empty input");
  }
  if (Buffer.byteLength(xml, "utf8") > MAX_FDX_BYTES) {
    throw new EngineError(
      "PAYLOAD_TOO_LARGE",
      `FDX payload exceeds maximum allowed size (${MAX_FDX_BYTES} bytes)`,
    );
  }
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new EngineError(
      "INVALID_INPUT",
      "Invalid FDX XML: DOCTYPE and ENTITY declarations are forbidden",
    );
  }
  if (!xml.includes("<FinalDraft") || !xml.includes("<Content")) {
    throw new EngineError(
      "INVALID_INPUT",
      "Invalid FDX XML: missing FinalDraft or Content root elements",
    );
  }

  let extractedTitle = DEFAULT_TITLE;
  const titlePageMatch = xml.match(
    /<TitlePage\b[^>]*>([\s\S]*?)<\/TitlePage>/i,
  );
  if (titlePageMatch?.[1]) {
    const titleParagraphRegex =
      /<Paragraph\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Paragraph>)/gi;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = titleParagraphRegex.exec(titlePageMatch[1])) !== null) {
      const attrs = parseAttributes(tMatch[1] ?? "");
      if (attrs.Type === "Title") {
        const candidate = extractParagraphText(tMatch[2] ?? "").trim();
        if (candidate.length > 0) {
          extractedTitle = candidate;
          break;
        }
      }
    }
  }

  const bodySource = xml.replace(
    /<TitlePage\b[^>]*>[\s\S]*?<\/TitlePage>/gi,
    "",
  );
  const contentMatch = bodySource.match(
    /<Content\b[^>]*>([\s\S]*?)<\/Content>/i,
  );
  if (!contentMatch?.[1]) {
    throw new EngineError("INVALID_INPUT", "Invalid FDX XML: missing body Content");
  }

  const contentXml = contentMatch[1];
  const paragraphRegex =
    /<Paragraph\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Paragraph>)/gi;

  const scenes: FdxScene[] = [];
  let currentScene: FdxScene | null = null;
  let parsedParagraphCount = 0;

  let match: RegExpExecArray | null;
  while ((match = paragraphRegex.exec(contentXml)) !== null) {
    const attrs = parseAttributes(match[1] ?? "");
    const type = attrs.Type?.trim();
    if (!type) continue;

    const text = extractParagraphText(match[2] ?? "");

    if (type === "Title") {
      if (extractedTitle === DEFAULT_TITLE && text.trim().length > 0) {
        extractedTitle = text.trim();
      }
      continue;
    }

    if (type === "Scene Heading") {
      parsedParagraphCount += 1;
      const heading = text.trim();
      const sceneNumber = deriveSceneNumber(
        attrs.Number,
        heading,
        scenes.length + 1,
      );
      const sceneId = attrs.SceneId?.trim();
      currentScene = {
        ...(sceneId ? { sceneId } : {}),
        sceneNumber,
        heading,
        blocks: [],
      };
      scenes.push(currentScene);
      continue;
    }

    if (VALID_BLOCK_TYPES.has(type as ScriptBlockType)) {
      parsedParagraphCount += 1;
      if (!currentScene) {
        currentScene = {
          sceneNumber: "S001",
          heading: "S#1. 무제",
          blocks: [],
        };
        scenes.push(currentScene);
      }
      currentScene.blocks.push({
        type: type as ScriptBlockType,
        text,
      });
    }
  }

  if (parsedParagraphCount === 0 || scenes.length === 0) {
    throw new EngineError(
      "INVALID_INPUT",
      "Invalid FDX XML: no script scenes or paragraphs found",
    );
  }

  return {
    title: extractedTitle,
    scenes,
  };
}

export function fdxDocumentToSceneInputs(doc: FdxDocument): ScriptSceneInput[] {
  return doc.scenes.map((scene) => ({
    ...(scene.sceneId ? { sceneId: scene.sceneId } : {}),
    sceneNumber: scene.sceneNumber,
    heading: scene.heading,
    blocks: scene.blocks,
  }));
}
