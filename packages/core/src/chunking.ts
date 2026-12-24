import type { Nodes, Root } from "mdast";
import { toString as mdastToString } from "mdast-util-to-string";
import type {
  countTokens as Cl100kCountTokens,
  decode as Cl100kDecode,
  encode as Cl100kEncode,
} from "gpt-tokenizer/encoding/cl100k_base";
import { hashTextForEmbedding } from "./utils/index.ts";
import { parseInkadeArtifactPayload } from "./markdown/artifact.ts";
import { parseAst } from "./markdown/ast.ts";
import { classifyInkadeFenceLang } from "./markdown/fence.ts";
import {
  isPlainProseWithoutMarkdownSyntax,
  splitLargeMarkdownAtTopLevelHeadings,
  splitOversizedMarkdownForParse,
  trimReadableExcerpt,
} from "./markdown/parse-once.ts";
import type {
  ContentTrustTier,
  DocumentKind,
  EntityRef,
  OutlineNode,
} from "./types/index.ts";
import type { OpenEntityType } from "./open-objects/types.ts";
import type { DocumentId, OutlineNodeId } from "./ids.ts";
import { DOCUMENT_KINDS } from "./types/common.ts";

interface BpeCodecApi {
  readonly countTokens: typeof Cl100kCountTokens;
  readonly encode: typeof Cl100kEncode;
  readonly decode: typeof Cl100kDecode;
}

interface BuiltinModuleHost {
  readonly getBuiltinModule?: (id: string) => {
    readonly createRequire?: (url: string) => (specifier: string) => BpeCodecApi;
  };
}

const TOKENIZER_SPECIFIER = ["gpt-tokenizer", "encoding", "cl100k_base"].join("/");
let cachedBpeCodec: BpeCodecApi | null | undefined;

function resolveBpeCodec(): BpeCodecApi | null {
  if (cachedBpeCodec !== undefined) {
    return cachedBpeCodec;
  }
  // `gpt-tokenizer` constructs `new TextDecoder` / `new TextEncoder` at import time;
  // guard on their existence and load lazily so Hermes/Mobile never crashes on import.
  if (typeof TextEncoder !== "function" || typeof TextDecoder !== "function") {
    cachedBpeCodec = null;
    return null;
  }
  try {
    const hostProcess = (globalThis as { readonly process?: BuiltinModuleHost }).process;
    const nodeModule = hostProcess?.getBuiltinModule?.("module");
    const req = nodeModule?.createRequire?.(import.meta.url);
    if (typeof req === "function") {
      cachedBpeCodec = req(TOKENIZER_SPECIFIER);
      return cachedBpeCodec;
    }
  } catch {
    // Graceful fallback below when running in runtimes without Node/Bun module loader.
  }
  cachedBpeCodec = null;
  return null;
}

/**
 * Counts the exact UTF-8 encoded byte length of a UTF-16 string without allocating a `Uint8Array`.
 * Matches `TextEncoder.encode(text).byteLength` identically, including lone surrogates (U+FFFD = 3 bytes).
 */
export function computeUtf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function estimateFallbackTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(computeUtf8ByteLength(text) / 3.5));
}

export type ChunkTokenCounterMode = "bpe" | "estimate";

const MAX_BPE_COUNT_INPUT_CHARS = 16_384;

function countTokensForMode(text: string, mode: ChunkTokenCounterMode): number {
  if (!text) return 0;
  if (mode === "estimate" || text.length > MAX_BPE_COUNT_INPUT_CHARS) {
    return estimateFallbackTokens(text);
  }
  return countBpeTokens(text);
}

function sliceUtf16Clean(text: string, maxChars: number): string {
  if (maxChars <= 0 || !text) return "";
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

export const DEFAULT_CHUNK_TARGET_TOKENS = 520;
export const DEFAULT_CHUNK_MIN_TOKENS = 400;
export const DEFAULT_CHUNK_MAX_TOKENS = 700;
export const DEFAULT_CHUNK_OVERLAP_RATIO = 0.15;

export interface ChunkingOptions {
  readonly minTokens?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly overlapRatio?: number | undefined;
  /** Token counting strategy: `"bpe"` (default, exact `cl100k_base`) or `"estimate"` (avoids loading BPE tables). */
  readonly tokenCounter?: ChunkTokenCounterMode | undefined;
}

export interface EntityChunkDraft extends EntityRef {
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
  readonly trustTier: ContentTrustTier;
  readonly chunkIndex: number;
  readonly headingPath: string | null;
  readonly nodeId: OutlineNodeId | null;
  readonly tokenCount: number;
  readonly snippet: string;
  readonly contentText: string;
  readonly contentHash: string;
}

export type DocumentChunkDraft = EntityChunkDraft;

/**
 * Counts exact BPE tokens using `cl100k_base` (via lazy `gpt-tokenizer` loading on Node/Bun),
 * falling back to UTF-8 estimation in stripped runtimes (e.g. Hermes) without `TextDecoder`.
 */
export function countBpeTokens(text: string): number {
  if (!text) return 0;
  const codec = resolveBpeCodec();
  return codec ? codec.countTokens(text) : estimateFallbackTokens(text);
}

/** Reports which counter `countBpeTokens` actually uses in this runtime. */
export function getTokenCountingMode(): "bpe" | "estimate" {
  return resolveBpeCodec() ? "bpe" : "estimate";
}

/**
 * Truncates text cleanly to at most `maxTokens` BPE tokens without splitting surrogate pairs.
 */
export function truncateToTokenBudget(text: string, maxTokens: number): string {
  const limit = Math.max(0, Math.floor(maxTokens));
  if (!text || limit === 0) return "";
  const codec = resolveBpeCodec();
  if (!codec) {
    return sliceUtf16Clean(text, limit * 3).trimEnd();
  }
  const ids = codec.encode(text);
  if (ids.length <= limit) return text;
  const sliced = codec.decode(ids.slice(0, limit));
  return sliced.replace(/\uFFFD+$/g, "").trimEnd();
}

function makeSnippet(text: string, maxChars = 200): string {
  return trimReadableExcerpt(text, maxChars);
}

/**
 * Normalizes a chunk, search, or briefing snippet by removing redundant title/heading
 * prefixes, leading hashtag dumps, internal `inkade://` URI templates, and broken
 * wikilink/markdown tails.
 */
export function cleanDisplaySnippet(
  rawText: string,
  options?: {
    readonly title?: string | undefined;
    readonly headingPath?: string | null | undefined;
    readonly maxLength?: number | undefined;
  },
): string {
  const maxLen = options?.maxLength ?? 200;
  let text = rawText.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return "";

  const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const candidates = [options?.title?.trim(), options?.headingPath?.trim()].filter(
    (v): v is string => Boolean(v && v.length > 0),
  );

  // Strip repeated leading title / heading prefixes and standalone #tag bursts
  for (let pass = 0; pass < 4; pass++) {
    const before = text;
    for (const prefix of candidates) {
      const re = new RegExp(`^${escapeRe(prefix)}(?:[\\s:：·—-]+|$)`, "i");
      text = text.replace(re, "").trimStart();
    }
    text = text.replace(/^(?:#[\p{L}\p{N}_/-]+\s*)+(?=\S|$)/gu, "").trimStart();
    if (text === before) break;
  }

  // Strip coalesced section heading markers `[Parent > Child]`, trailing `[Citations]`,
  // literal wikilink wrappers `[[Title|Alias]]` -> Title/Alias, and embedded `[N]` ref numbers
  text = text.replace(/\[[^\]\n]+\s>\s[^\]\n]+\]\s*/g, " ");
  text = text.replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (_, target: string, alias?: string) =>
    (alias ?? target).trim(),
  );
  text = text.replace(/(?:^|\s)\[\d+\](?=\s|$)/g, " ");
  text = text.replace(/\s+([。，、；：！？])/g, "$1").replace(/\s+/g, " ").trim();
  text = text.replace(/^(?:\[Citations\]|Citations)\s*/i, "").trimStart();

  return trimReadableExcerpt(text, maxLen);
}

const LARGE_SINGLE_BLOCK_SLICE_CHARS = 12_288;
const LARGE_SINGLE_BLOCK_MAX_CHARS_PER_TOKEN = 128;

function findBoundedSliceEnd(text: string, start: number, maxSliceChars: number): number {
  const rawEnd = Math.min(text.length, start + maxSliceChars);
  if (rawEnd >= text.length) return text.length;
  let end = rawEnd;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  const searchFloor = Math.max(start + Math.floor(maxSliceChars * 0.85), start + 1);
  for (let idx = end - 1; idx >= searchFloor; idx -= 1) {
    const ch = text.charCodeAt(idx);
    if (ch === 0x20 || ch === 0x0a || ch === 0x09 || ch === 0x0d) {
      // Split before whitespace so cl100k_base keeps leading-space tokens intact across windows.
      return idx;
    }
  }
  return end;
}

function splitTokenWindowSlices(
  codec: BpeCodecApi,
  clean: string,
  safeMax: number,
  step: number,
): string[] {
  const pieces: string[] = [];
  let carryTokens: number[] = [];
  let offset = 0;
  let tailCoveredByLastChunk = false;

  while (offset < clean.length) {
    const sliceEnd = findBoundedSliceEnd(clean, offset, LARGE_SINGLE_BLOCK_SLICE_CHARS);
    const windowText = clean.slice(offset, sliceEnd);
    offset = sliceEnd;
    const windowTokens = codec.encode(windowText);
    if (windowTokens.length > 0) {
      tailCoveredByLastChunk = false;
    }
    const combined = carryTokens;
    for (let i = 0; i < windowTokens.length; i += 1) {
      const id = windowTokens[i];
      if (id !== undefined) combined.push(id);
    }
    let cursor = 0;
    while (cursor + safeMax <= combined.length) {
      const end = cursor + safeMax;
      const segment = codec
        .decode(combined.slice(cursor, end))
        .replace(/^\uFFFD+|\uFFFD+$/g, "")
        .trim();
      if (segment) pieces.push(segment);
      tailCoveredByLastChunk = end === combined.length;
      if (offset >= clean.length && end === combined.length) {
        carryTokens = [];
        cursor = combined.length;
        break;
      }
      cursor += step;
    }
    carryTokens = cursor < combined.length ? combined.slice(cursor) : [];
  }

  if (!tailCoveredByLastChunk && carryTokens.length > 0) {
    const tail = codec
      .decode(carryTokens)
      .replace(/^\uFFFD+|\uFFFD+$/g, "")
      .trim();
    if (tail) pieces.push(tail);
  }
  return pieces;
}

function splitLongTextByTokens(
  text: string,
  maxTokens: number,
  overlapTokens: number,
  tokenCounter: ChunkTokenCounterMode,
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const codec = tokenCounter === "estimate" ? null : resolveBpeCodec();
  if (!codec) {
    const safeMaxChars = Math.max(96, maxTokens * 3);
    if (clean.length <= safeMaxChars) return [clean];
    const safeOverlapChars = Math.min(Math.max(0, overlapTokens * 3), Math.floor(safeMaxChars * 0.4));
    const charStep = Math.max(48, safeMaxChars - safeOverlapChars);
    const segments: string[] = [];
    for (let start = 0; start < clean.length; start += charStep) {
      const seg = sliceUtf16Clean(clean.slice(start), safeMaxChars).trim();
      if (seg) segments.push(seg);
      if (start + safeMaxChars >= clean.length) break;
    }
    return segments;
  }

  const safeMax = Math.max(32, maxTokens);
  const safeOverlap = Math.min(Math.max(0, overlapTokens), Math.floor(safeMax * 0.4));
  const step = Math.max(16, safeMax - safeOverlap);

  if (clean.length > LARGE_SINGLE_BLOCK_SLICE_CHARS) {
    return splitTokenWindowSlices(codec, clean, safeMax, step);
  }

  const tokenIds = codec.encode(clean);
  if (tokenIds.length <= maxTokens) {
    return [clean];
  }

  const pieces: string[] = [];
  for (let start = 0; start < tokenIds.length; start += step) {
    const end = Math.min(tokenIds.length, start + safeMax);
    const segment = codec
      .decode(tokenIds.slice(start, end))
      .replace(/^\uFFFD+|\uFFFD+$/g, "")
      .trim();
    if (segment) {
      pieces.push(segment);
    }
    if (end >= tokenIds.length) {
      break;
    }
  }
  return pieces;
}

interface RawSemanticSection {
  readonly headingPath: string | null;
  readonly nodeId: OutlineNodeId | null;
  readonly blocks: readonly string[];
}

function extractNodePlainText(node: Nodes): string {
  if (node.type === "yaml") return "";
  if (node.type === "code") {
    const fenceKind = classifyInkadeFenceLang(node.lang);
    if (fenceKind === "view" || fenceKind === "pending") return "";
    if (fenceKind === "artifact") {
      const payload = parseInkadeArtifactPayload(node.value ?? "");
      return payload.title ? `[Artifact] ${payload.title}` : "";
    }
    const label = node.lang ? `[${node.lang}] ` : "";
    return `${label}${node.value}`.trim();
  }
  if (node.type === "list") {
    return node.children
      .map((item) => mdastToString(item).replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(" · ");
  }
  if (node.type === "table") {
    return node.children
      .map((row) =>
        row.type === "tableRow"
          ? row.children
              .map((cell) => mdastToString(cell).replace(/\s+/g, " ").trim())
              .filter(Boolean)
              .join(" ")
          : mdastToString(row).replace(/\s+/g, " ").trim(),
      )
      .filter(Boolean)
      .join(" · ");
  }
  return mdastToString(node).replace(/\s+/g, " ").trim();
}

function extractMarkdownSections(markdown: string, docTitle: string): RawSemanticSection[] {
  const trimmed = markdown.trim();
  if (!trimmed) {
    return docTitle.trim()
      ? [{ headingPath: null, nodeId: null, blocks: [docTitle.trim()] }]
      : [];
  }

  if (isPlainProseWithoutMarkdownSyntax(trimmed)) {
    const blocks = trimmed
      .split(/\n[ \t]*\n+/)
      .map((part) => part.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    if (blocks.length === 0 && docTitle.trim()) {
      return [{ headingPath: null, nodeId: null, blocks: [docTitle.trim()] }];
    }
    return blocks.length > 0 ? [{ headingPath: null, nodeId: null, blocks }] : [];
  }

  const headingChunks =
    splitLargeMarkdownAtTopLevelHeadings(trimmed) ??
    splitOversizedMarkdownForParse(trimmed);
  const ranges = headingChunks ?? [{ start: 0, end: trimmed.length }];

  const sections: Array<{
    headingPath: string | null;
    blocks: string[];
  }> = [];

  const headingStack: Array<{ depth: number; text: string }> = [];
  let currentHeadingPath: string | null = null;
  let currentBlocks: string[] = [];

  const flushCurrent = () => {
    if (currentBlocks.length > 0) {
      sections.push({
        headingPath: currentHeadingPath,
        blocks: currentBlocks,
      });
      currentBlocks = [];
    }
  };

  for (const range of ranges) {
    const slice =
      range.start === 0 && range.end === trimmed.length
        ? trimmed
        : trimmed.slice(range.start, range.end);
    const tree: Root = parseAst(slice);
    for (const child of tree.children) {
      if (child.type === "yaml") continue;
      if (child.type === "heading") {
        const headingText = mdastToString(child).replace(/\s+/g, " ").trim();
        if (child.depth <= 3) {
          flushCurrent();
          while (
            headingStack.length > 0 &&
            (headingStack[headingStack.length - 1]?.depth ?? 0) >= child.depth
          ) {
            headingStack.pop();
          }
          if (headingText) {
            headingStack.push({ depth: child.depth, text: headingText });
          }
          currentHeadingPath =
            headingStack.length > 0 ? headingStack.map((h) => h.text).join(" > ") : null;
          if (headingText) {
            currentBlocks.push(headingText);
          }
        } else if (headingText) {
          currentBlocks.push(headingText);
        }
        continue;
      }

      const blockText = extractNodePlainText(child);
      if (blockText) {
        currentBlocks.push(blockText);
      }
    }
  }
  flushCurrent();

  if (sections.length === 0 && docTitle.trim()) {
    return [{ headingPath: null, nodeId: null, blocks: [docTitle.trim()] }];
  }

  return sections.map((section) => ({
    headingPath: section.headingPath,
    nodeId: null,
    blocks: section.blocks,
  }));
}

function extractOutlineSubtreeSections(
  outlineNodes: readonly OutlineNode[],
): RawSemanticSection[] {
  const active = outlineNodes.filter((n) => n.deletedAt === null);
  if (active.length === 0) return [];

  const childrenByParent = new Map<string, OutlineNode[]>();
  const roots: OutlineNode[] = [];
  const activeIdSet = new Set(active.map((n) => n.id));

  for (const node of active) {
    if (!node.parentNodeId || !activeIdSet.has(node.parentNodeId)) {
      roots.push(node);
    } else {
      const list = childrenByParent.get(node.parentNodeId);
      if (list) list.push(node);
      else childrenByParent.set(node.parentNodeId, [node]);
    }
  }

  const sortNodes = (list: OutlineNode[]) =>
    list.sort((a, b) => a.orderKey.localeCompare(b.orderKey));
  sortNodes(roots);
  for (const list of childrenByParent.values()) {
    sortNodes(list);
  }

  const formatNodeLine = (node: OutlineNode, depth: number): string => {
    const indent = depth > 0 ? `${"  ".repeat(depth)}- ` : "- ";
    const checkPrefix =
      node.checked === true ? "[x] " : node.checked === false ? "[ ] " : "";
    const main = (node.contentText || node.contentMarkdown || "").replace(/\s+/g, " ").trim();
    const note = (node.noteText ?? node.noteMarkdown ?? "").replace(/\s+/g, " ").trim();
    if (!main && !note) return "";
    return note ? `${indent}${checkPrefix}${main}\n${"  ".repeat(depth + 1)}${note}` : `${indent}${checkPrefix}${main}`;
  };

  const collectLines = (node: OutlineNode, depth: number, out: string[]): void => {
    const line = formatNodeLine(node, depth);
    if (line) out.push(line);
    const children = childrenByParent.get(node.id) ?? [];
    for (const child of children) {
      collectLines(child, depth + 1, out);
    }
  };

  const sections: RawSemanticSection[] = [];
  for (const root of roots) {
    const rootLabel = (root.contentText || root.contentMarkdown).replace(/\s+/g, " ").trim();
    const blocks: string[] = [];
    collectLines(root, 0, blocks);
    if (blocks.length === 0) continue;
    sections.push({
      headingPath: rootLabel ? makeSnippet(rootLabel, 80) : null,
      nodeId: root.id,
      blocks,
    });
  }

  return sections;
}

function packSectionIntoChunks(
  section: RawSemanticSection,
  docTitle: string,
  tags: readonly string[],
  maxTokens: number,
  overlapTokens: number,
  tokenCounter: ChunkTokenCounterMode,
): Array<{
  readonly headingPath: string | null;
  readonly nodeId: OutlineNodeId | null;
  readonly contentText: string;
  readonly snippetText: string;
}> {
  const cleanTitle = docTitle.trim();
  let cleanHeading = section.headingPath ? section.headingPath.trim() : "";
  if (cleanTitle && cleanHeading) {
    const prefix = `${cleanTitle} > `;
    if (cleanHeading.toLowerCase().startsWith(prefix.toLowerCase())) {
      cleanHeading = cleanHeading.slice(prefix.length).trim();
    } else if (cleanHeading.toLowerCase() === cleanTitle.toLowerCase()) {
      cleanHeading = "";
    }
  }

  const prefixLines: string[] = [];
  if (cleanTitle) {
    prefixLines.push(cleanTitle);
  }
  if (cleanHeading) {
    prefixLines.push(cleanHeading);
  }
  if (tags.length > 0) {
    prefixLines.push(tags.map((t) => `#${t}`).join(" "));
  }
  const header = prefixLines.join("\n");
  const headerTokens = header ? countTokensForMode(`${header}\n`, tokenCounter) : 0;
  const bodyBudget = Math.max(120, maxTokens - headerTokens);

  const chunks: Array<{
    readonly headingPath: string | null;
    readonly nodeId: OutlineNodeId | null;
    readonly contentText: string;
    readonly snippetText: string;
  }> = [];

  const toSnippetSource = (rawBody: string): string => {
    const prefixLimit = Math.max(1_024, (cleanTitle.length + cleanHeading.length) * 4 + 512);
    const bounded =
      rawBody.length > prefixLimit && !rawBody.startsWith("#")
        ? sliceUtf16Clean(rawBody, prefixLimit)
        : rawBody;
    return cleanDisplaySnippet(bounded, {
      title: cleanTitle,
      headingPath: section.headingPath ?? cleanHeading,
      maxLength: 200,
    });
  };

  let currentBlocks: string[] = [];
  let currentTokens = 0;

  const flushBlocks = () => {
    if (currentBlocks.length === 0) return;
    const body = currentBlocks.join("\n\n").trim();
    if (!body) {
      currentBlocks = [];
      currentTokens = 0;
      return;
    }
    const contentText = header ? `${header}\n\n${body}` : body;
    chunks.push({
      headingPath: section.headingPath,
      nodeId: section.nodeId,
      contentText,
      snippetText: toSnippetSource(body),
    });

    // Retain trailing ~15% overlap blocks for next chunk when continuing within same section.
    const overlapCarry: string[] = [];
    let overlapCount = 0;
    for (let i = currentBlocks.length - 1; i >= 0; i--) {
      const blk = currentBlocks[i] ?? "";
      const blkTokens = countTokensForMode(blk, tokenCounter);
      if (overlapCount + blkTokens > overlapTokens && overlapCarry.length > 0) {
        break;
      }
      overlapCarry.unshift(blk);
      overlapCount += blkTokens;
      if (overlapCount >= overlapTokens) break;
    }
    currentBlocks = overlapCarry;
    currentTokens = overlapCount;
  };

  const oversizedBlockThreshold = Math.max(
    LARGE_SINGLE_BLOCK_SLICE_CHARS,
    bodyBudget * LARGE_SINGLE_BLOCK_MAX_CHARS_PER_TOKEN,
  );
  for (const block of section.blocks) {
    const definitelyOversized = block.length > oversizedBlockThreshold;
    const blockTokens = definitelyOversized ? bodyBudget + 1 : countTokensForMode(block, tokenCounter);
    if (blockTokens > bodyBudget) {
      if (currentBlocks.length > 0) {
        flushBlocks();
        currentBlocks = [];
        currentTokens = 0;
      }
      const splits = splitLongTextByTokens(block, bodyBudget, overlapTokens, tokenCounter);
      for (const piece of splits) {
        const contentText = header ? `${header}\n\n${piece}` : piece;
        chunks.push({
          headingPath: section.headingPath,
          nodeId: section.nodeId,
          contentText,
          snippetText: toSnippetSource(piece),
        });
      }
      continue;
    }

    if (currentTokens + blockTokens > bodyBudget && currentBlocks.length > 0) {
      flushBlocks();
      // Ensure the newly added block does not overflow after overlap carry
      while (currentTokens + blockTokens > bodyBudget && currentBlocks.length > 0) {
        const removed = currentBlocks.shift() ?? "";
        currentTokens = Math.max(0, currentTokens - countTokensForMode(removed, tokenCounter));
      }
    }

    currentBlocks.push(block);
    currentTokens += blockTokens;
  }

  if (currentBlocks.length > 0) {
    const body = currentBlocks.join("\n\n").trim();
    if (body) {
      const contentText = header ? `${header}\n\n${body}` : body;
      const lastChunk = chunks[chunks.length - 1];
      if (!lastChunk || lastChunk.contentText !== contentText) {
        chunks.push({
          headingPath: section.headingPath,
          nodeId: section.nodeId,
          contentText,
          snippetText: toSnippetSource(body),
        });
      }
    }
  }

  return chunks;
}

export interface ChunkEntityInput {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly scopeRootType?: OpenEntityType | undefined;
  readonly scopeRootId?: string | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly title: string;
  readonly kind?: DocumentKind | undefined;
  readonly contentMarkdown: string;
  readonly contentText?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly pdfPages?: readonly { readonly page: number; readonly text: string }[] | undefined;
}

function sectionApproxCharLength(sec: RawSemanticSection): number {
  let len = 0;
  for (let i = 0; i < sec.blocks.length; i += 1) {
    len += (sec.blocks[i]?.length ?? 0) + 1;
    if (len > LARGE_SINGLE_BLOCK_SLICE_CHARS) return len;
  }
  return len;
}

function coalesceTinySections(
  rawSections: readonly RawSemanticSection[],
  minTokens: number,
  maxTokens: number,
  tokenCounter: ChunkTokenCounterMode,
): RawSemanticSection[] {
  const coalesced: RawSemanticSection[] = [];
  for (const sec of rawSections) {
    const prev = coalesced[coalesced.length - 1];
    if (
      !prev ||
      sectionApproxCharLength(sec) > LARGE_SINGLE_BLOCK_SLICE_CHARS ||
      sectionApproxCharLength(prev) > LARGE_SINGLE_BLOCK_SLICE_CHARS ||
      prev.nodeId !== sec.nodeId ||
      prev.headingPath?.startsWith("Page ") ||
      sec.headingPath?.startsWith("Page ")
    ) {
      coalesced.push(sec);
      continue;
    }
    const secText = sec.blocks.join("\n");
    const secTokens = countTokensForMode(secText, tokenCounter);
    if (
      secTokens < Math.floor(minTokens * 0.45) &&
      countTokensForMode(prev.blocks.join("\n"), tokenCounter) + secTokens <= maxTokens - 60
    ) {
      coalesced[coalesced.length - 1] = {
        headingPath: prev.headingPath ?? sec.headingPath,
        nodeId: prev.nodeId ?? sec.nodeId,
        blocks: [
          ...prev.blocks,
          ...(sec.headingPath && sec.headingPath !== prev.headingPath
            ? [`[${sec.headingPath}]`, ...sec.blocks]
            : sec.blocks),
        ],
      };
    } else {
      coalesced.push(sec);
    }
  }
  return coalesced;
}

/**
 * Splits any Inkade entity (document, task, project, comment, etc.) into semantic BPE-bounded
 * chunks carrying `EntityRef`, `scopeRootType`/`scopeRootId`, and `trustTier`.
 */
export function chunkEntityContent(
  input: ChunkEntityInput,
  options?: ChunkingOptions,
): readonly EntityChunkDraft[] {
  const minTokens = Math.max(64, options?.minTokens ?? DEFAULT_CHUNK_MIN_TOKENS);
  const maxTokens = Math.max(minTokens, options?.maxTokens ?? DEFAULT_CHUNK_MAX_TOKENS);
  const overlapRatio = Math.min(0.4, Math.max(0, options?.overlapRatio ?? DEFAULT_CHUNK_OVERLAP_RATIO));
  const overlapTokens = Math.round(maxTokens * overlapRatio);
  const tokenCounter: ChunkTokenCounterMode = options?.tokenCounter ?? "bpe";
  const tags = input.tags ?? [];

  let rawSections: RawSemanticSection[] = [];
  if (input.kind === DOCUMENT_KINDS.byKey.Outline && input.outlineNodes && input.outlineNodes.length > 0) {
    rawSections = extractOutlineSubtreeSections(input.outlineNodes);
  }
  if (rawSections.length === 0) {
    const mdSource = input.contentMarkdown.trim() || (input.contentText ?? "").trim();
    rawSections = extractMarkdownSections(mdSource, input.title);
  }
  if (input.pdfPages && input.pdfPages.length > 0) {
    for (const pdfPage of input.pdfPages) {
      const clean = pdfPage.text.replace(/\s+/g, " ").trim();
      if (!clean) continue;
      rawSections.push({
        headingPath: `Page ${pdfPage.page}`,
        nodeId: null,
        blocks: [clean],
      });
    }
  }

  const coalesced = coalesceTinySections(rawSections, minTokens, maxTokens, tokenCounter);
  const expanded: Array<{
    readonly headingPath: string | null;
    readonly nodeId: OutlineNodeId | null;
    readonly contentText: string;
    readonly snippetText: string;
  }> = [];

  for (const sec of coalesced) {
    expanded.push(...packSectionIntoChunks(sec, input.title, tags, maxTokens, overlapTokens, tokenCounter));
  }

  if (expanded.length === 0 && input.title.trim()) {
    const fallbackText = [input.title.trim(), ...tags.map((t) => `#${t}`)].join("\n");
    expanded.push({
      headingPath: null,
      nodeId: null,
      contentText: fallbackText,
      snippetText: "",
    });
  }

  const scopeRootType = input.scopeRootType ?? input.entityType;
  const scopeRootId = input.scopeRootId ?? input.entityId;
  const trustTier = input.trustTier ?? "owner_authored";

  return expanded.map((item, chunkIndex) => ({
    entityType: input.entityType,
    entityId: input.entityId,
    scopeRootType,
    scopeRootId,
    trustTier,
    chunkIndex,
    headingPath: item.headingPath,
    nodeId: item.nodeId,
    tokenCount: countTokensForMode(item.contentText, tokenCounter),
    snippet: makeSnippet(item.snippetText),
    contentText: item.contentText,
    contentHash: hashTextForEmbedding(item.contentText),
  }));
}

/**
 * Splits an Inkade document (Markdown article/clip or Outline subtree) into semantic BPE-bounded chunks
 * targeting 400–700 tokens with ~15% overlap while preserving `headingPath`, `nodeId`, and `EntityRef`.
 */
export function chunkDocumentContent(
  input: {
    readonly docId?: DocumentId | undefined;
    readonly entityType?: OpenEntityType | undefined;
    readonly entityId?: string | undefined;
    readonly scopeRootType?: OpenEntityType | undefined;
    readonly scopeRootId?: string | undefined;
    readonly trustTier?: ContentTrustTier | undefined;
    readonly title: string;
    readonly kind: DocumentKind;
    readonly contentMarkdown: string;
    readonly contentText?: string | undefined;
    readonly tags?: readonly string[] | undefined;
    readonly outlineNodes?: readonly OutlineNode[] | undefined;
    readonly pdfPages?: readonly { readonly page: number; readonly text: string }[] | undefined;
  },
  options?: ChunkingOptions,
): readonly EntityChunkDraft[] {
  const entityType = input.entityType ?? "document";
  const entityId = input.entityId ?? input.docId ?? "";
  return chunkEntityContent(
    {
      ...input,
      entityType,
      entityId,
      scopeRootType: input.scopeRootType ?? entityType,
      scopeRootId: input.scopeRootId ?? entityId,
      trustTier: input.trustTier ?? "owner_authored",
    },
    options,
  );
}
