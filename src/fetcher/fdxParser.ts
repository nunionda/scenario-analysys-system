import { EngineError } from "../contracts/errors.js";
import {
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

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  textParts: string[];
}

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

/**
 * Single left-to-right strict XML tree parser that handles processing instructions,
 * real XML comments, CDATA sections (preserving literal `<!-- ... -->` inside CDATA),
 * DTD/ENTITY rejection, quote-aware `>` scanning, and balanced closing tags.
 */
function parseStrictXmlRoot(xml: string): XmlNode {
  const stripped = xml.replace(/^\uFEFF/, "");

  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let pos = 0;
  const len = stripped.length;

  while (pos < len) {
    const lt = stripped.indexOf("<", pos);
    if (lt === -1) {
      const trailing = stripped.slice(pos);
      if (trailing.trim().length > 0) {
        if (stack.length === 0) {
          throw new EngineError(
            "INVALID_INPUT",
            "Invalid FDX XML: unexpected text outside root element",
          );
        }
        stack[stack.length - 1]!.textParts.push(unescapeXml(trailing));
      }
      break;
    }

    if (lt > pos) {
      const textChunk = stripped.slice(pos, lt);
      if (stack.length > 0) {
        stack[stack.length - 1]!.textParts.push(unescapeXml(textChunk));
      } else if (textChunk.trim().length > 0) {
        throw new EngineError(
          "INVALID_INPUT",
          "Invalid FDX XML: unexpected text before root element",
        );
      }
    }

    // XML declaration / processing instruction (`<?...?>`)
    if (stripped.startsWith("<?", lt)) {
      const piEnd = stripped.indexOf("?>", lt + 2);
      if (piEnd === -1) {
        throw new EngineError(
          "INVALID_INPUT",
          "Invalid FDX XML: unclosed processing instruction",
        );
      }
      pos = piEnd + 2;
      continue;
    }

    // Real XML comment (`<!--...-->`) — skipped ONLY outside CDATA
    if (stripped.startsWith("<!--", lt)) {
      const commentEnd = stripped.indexOf("-->", lt + 4);
      if (commentEnd === -1) {
        throw new EngineError("INVALID_INPUT", "Invalid FDX XML: unclosed comment");
      }
      pos = commentEnd + 3;
      continue;
    }

    // CDATA section (`<![CDATA[...]]>`) — preserves exact literal contents (including `<!-- ... -->`)
    if (stripped.startsWith("<![CDATA[", lt)) {
      const cdataEnd = stripped.indexOf("]]>", lt + 9);
      if (cdataEnd === -1) {
        throw new EngineError(
          "INVALID_INPUT",
          "Invalid FDX XML: unclosed CDATA section",
        );
      }
      if (stack.length > 0) {
        stack[stack.length - 1]!.textParts.push(stripped.slice(lt + 9, cdataEnd));
      }
      pos = cdataEnd + 3;
      continue;
    }

    // Forbid DOCTYPE / ENTITY declarations outside CDATA
    if (/^<!(?:DOCTYPE|ENTITY)\b/i.test(stripped.slice(lt, lt + 16))) {
      throw new EngineError(
        "INVALID_INPUT",
        "Invalid FDX XML: DOCTYPE and ENTITY declarations are forbidden",
      );
    }

    // Scan until closing `>` while respecting single/double-quoted attribute values
    let gt = -1;
    let inSingle = false;
    let inDouble = false;
    for (let i = lt + 1; i < len; i += 1) {
      const ch = stripped[i];
      if (ch === "'" && !inDouble) {
        inSingle = !inSingle;
      } else if (ch === '"' && !inSingle) {
        inDouble = !inDouble;
      } else if (ch === ">" && !inSingle && !inDouble) {
        gt = i;
        break;
      }
    }
    if (gt === -1 || inSingle || inDouble) {
      throw new EngineError("INVALID_INPUT", "Invalid FDX XML: unclosed tag");
    }

    const rawTag = stripped.slice(lt + 1, gt).trim();
    pos = gt + 1;

    if (!rawTag) {
      throw new EngineError("INVALID_INPUT", "Invalid FDX XML: empty tag");
    }

    // Closing tag
    if (rawTag.startsWith("/")) {
      const closeName = rawTag.slice(1).trim();
      const top = stack.pop();
      if (!top || top.tag !== closeName) {
        throw new EngineError(
          "INVALID_INPUT",
          "Invalid FDX XML: mismatched closing tag",
        );
      }
      continue;
    }

    const selfClosing = rawTag.endsWith("/");
    const tagBody = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const tagMatch = tagBody.match(/^([A-Za-z_][\w:.-]*)([\s\S]*)$/);
    if (!tagMatch?.[1]) {
      throw new EngineError("INVALID_INPUT", "Invalid FDX XML: malformed tag name");
    }

    const node: XmlNode = {
      tag: tagMatch[1],
      attrs: parseAttributes(tagMatch[2] ?? ""),
      children: [],
      textParts: [],
    };

    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(node);
    } else {
      if (root !== null) {
        throw new EngineError(
          "INVALID_INPUT",
          "Invalid FDX XML: multiple root elements",
        );
      }
      root = node;
    }

    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (stack.length > 0) {
    throw new EngineError(
      "INVALID_INPUT",
      "Invalid FDX XML: truncated document with unclosed tag",
    );
  }
  if (!root) {
    throw new EngineError("INVALID_INPUT", "Invalid FDX XML: missing root element");
  }
  return root;
}

function collectNodeText(node: XmlNode): string {
  const parts: string[] = [];
  const walk = (n: XmlNode): void => {
    for (const t of n.textParts) parts.push(t);
    for (const c of n.children) walk(c);
  };
  walk(node);
  return parts.join("");
}

function extractParagraphText(paragraphNode: XmlNode): string {
  const textRuns = paragraphNode.children.filter((c) => c.tag === "Text");
  if (textRuns.length > 0) {
    return textRuns.map((run) => collectNodeText(run)).join("");
  }
  return collectNodeText(paragraphNode).trim();
}

/**
 * Matches marionette-production-os `apps/web/src/lib/adapters/fdx.ts` L99-116:
 * preserves explicit `Number` attribute verbatim, derives Korean `S#` or zero-padded index.
 */
function deriveSceneNumber(
  rawNumber: string | undefined,
  heading: string,
  nextIndex: number,
): string {
  const trimmedNumber = rawNumber?.trim();
  if (trimmedNumber) {
    return trimmedNumber;
  }
  const koreanMatch = heading.match(/S#\s*(\d+[A-Za-z]?)/i);
  if (koreanMatch?.[1]) {
    const token = koreanMatch[1];
    return /^\d+$/.test(token)
      ? `S${token.padStart(3, "0")}`
      : `S${token.toUpperCase()}`;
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

  const root = parseStrictXmlRoot(xml);
  if (root.tag !== "FinalDraft") {
    throw new EngineError(
      "INVALID_INPUT",
      "Invalid FDX XML: root element must be <FinalDraft>",
    );
  }

  let extractedTitle = DEFAULT_TITLE;
  const titlePage = root.children.find((c) => c.tag === "TitlePage");
  if (titlePage) {
    const titleContent = titlePage.children.find((c) => c.tag === "Content");
    const titleParagraphs = titleContent?.children.filter(
      (c) => c.tag === "Paragraph",
    );
    if (titleParagraphs) {
      for (const para of titleParagraphs) {
        if (para.attrs.Type?.trim() === "Title") {
          const candidate = extractParagraphText(para).trim();
          if (candidate.length > 0) {
            extractedTitle = candidate;
            break;
          }
        }
      }
    }
  }

  const bodyContent = root.children.find((c) => c.tag === "Content");
  if (!bodyContent) {
    throw new EngineError(
      "INVALID_INPUT",
      "Invalid FDX XML: missing body <Content> element",
    );
  }

  const scenes: FdxScene[] = [];
  let currentScene: FdxScene | null = null;
  let parsedParagraphCount = 0;

  for (const child of bodyContent.children) {
    if (child.tag !== "Paragraph") continue;
    const type = child.attrs.Type?.trim();
    if (!type) continue;

    const text = extractParagraphText(child);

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
        child.attrs.Number,
        heading,
        scenes.length + 1,
      );
      const sceneId = child.attrs.SceneId?.trim();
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
