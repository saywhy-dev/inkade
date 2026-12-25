import { ATTACHMENT_EXTRACTION_STATUSES } from "@inkade/core/pure";
import { BLOB_EXTRACTION_ERROR_CODES } from "@inkade/core/worker-safe";
import type { ParsedMarkdownDocument } from "@inkade/core/compute-lite";
import {
  PDF_DERIVATIVE_KIND_KEYS,
  type PdfDerivativeKind,
  type PdfDerivativeOutput,
  type PdfExtractionWireResult,
} from "../blob/pdf-extract-pure.ts";
import { isPlainRecord } from "./job-protocol.ts";

/**
 * Pure TypeScript receiving-side guards for compute subprocess output artifacts.
 * Zero `zod`, zero `@inkade/db`, zero `hono`, and zero unsafe `as T` casts.
 */

type ComputeTocEntry = ParsedMarkdownDocument["sections"][number];
type ComputeExtractedWikilink = ParsedMarkdownDocument["wikilinks"][number];

function readStringOrNull(value: unknown): string | null {
  if (typeof value === "string") return value;
  return null;
}

function readFiniteOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function readNonNegativeIntOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  return null;
}

function readNullableString(
  value: unknown,
): { readonly ok: true; readonly value: string | null } | { readonly ok: false } {
  if (value === null || typeof value === "string") return { ok: true, value };
  return { ok: false };
}

function narrowPdfDerivativeKind(value: unknown): PdfDerivativeKind | null {
  if (value === PDF_DERIVATIVE_KIND_KEYS.PdfPages) return PDF_DERIVATIVE_KIND_KEYS.PdfPages;
  if (value === PDF_DERIVATIVE_KIND_KEYS.Metadata) return PDF_DERIVATIVE_KIND_KEYS.Metadata;
  if (value === PDF_DERIVATIVE_KIND_KEYS.ExtractedText) {
    return PDF_DERIVATIVE_KIND_KEYS.ExtractedText;
  }
  return null;
}

function parsePdfDerivativeOutput(value: unknown): PdfDerivativeOutput | null {
  if (!isPlainRecord(value)) return null;
  const kind = narrowPdfDerivativeKind(value.kind);
  const payloadJson = readStringOrNull(value.payloadJson);
  const byteSize = readNonNegativeIntOrNull(value.byteSize);
  if (kind === null || payloadJson === null || byteSize === null) return null;
  if (byteSize !== Buffer.byteLength(payloadJson, "utf8")) return null;
  if (value.errorCode !== undefined && value.errorCode !== null) {
    if (!BLOB_EXTRACTION_ERROR_CODES.is(value.errorCode)) return null;
    return { kind, payloadJson, byteSize, errorCode: value.errorCode };
  }
  return {
    kind,
    payloadJson,
    byteSize,
    ...(value.errorCode === null ? { errorCode: null } : {}),
  };
}

export function guardPdfExtractionWireResult(value: unknown): PdfExtractionWireResult | null {
  if (!isPlainRecord(value)) return null;
  if (value.status !== ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready) return null;
  if (!Array.isArray(value.derivatives)) return null;
  const derivatives: PdfDerivativeOutput[] = [];
  for (const item of value.derivatives) {
    const parsed = parsePdfDerivativeOutput(item);
    if (parsed === null) return null;
    derivatives.push(parsed);
  }
  if (value.indexText !== undefined && typeof value.indexText !== "string") return null;
  return {
    status: ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready,
    derivatives,
    ...(typeof value.indexText === "string" ? { indexText: value.indexText } : {}),
  };
}

function parseTocEntry(value: unknown): ComputeTocEntry | null {
  if (!isPlainRecord(value)) return null;
  const depth = readFiniteOrNull(value.depth);
  const text = readStringOrNull(value.text);
  const slug = readStringOrNull(value.slug);
  const startOffset = readFiniteOrNull(value.startOffset);
  const endOffset = readFiniteOrNull(value.endOffset);
  if (
    depth === null ||
    text === null ||
    slug === null ||
    startOffset === null ||
    endOffset === null ||
    !Array.isArray(value.path)
  ) {
    return null;
  }
  const path: string[] = [];
  for (const segment of value.path) {
    if (typeof segment !== "string") return null;
    path.push(segment);
  }
  return { depth, text, slug, path, startOffset, endOffset };
}

function parseWikilink(value: unknown): ComputeExtractedWikilink | null {
  if (!isPlainRecord(value)) return null;
  const raw = readStringOrNull(value.raw);
  const targetSlugOrTitle = readStringOrNull(value.targetSlugOrTitle);
  const anchorText = readNullableString(value.anchorText);
  const alias = readNullableString(value.alias);
  const contextSnippet = readStringOrNull(value.contextSnippet);
  if (
    raw === null ||
    targetSlugOrTitle === null ||
    !anchorText.ok ||
    !alias.ok ||
    contextSnippet === null
  ) {
    return null;
  }
  return {
    raw,
    targetSlugOrTitle,
    anchorText: anchorText.value,
    alias: alias.value,
    contextSnippet,
  };
}

export function guardParsedMarkdownDocument(value: unknown): ParsedMarkdownDocument | null {
  if (!isPlainRecord(value)) return null;
  const plainText = readStringOrNull(value.plainText);
  const excerpt = readStringOrNull(value.excerpt);
  if (
    plainText === null ||
    excerpt === null ||
    !Array.isArray(value.inlineTags) ||
    !Array.isArray(value.wikilinks) ||
    !Array.isArray(value.sections)
  ) {
    return null;
  }
  const inlineTags: string[] = [];
  for (const tag of value.inlineTags) {
    if (typeof tag !== "string") return null;
    inlineTags.push(tag);
  }
  const wikilinks: ComputeExtractedWikilink[] = [];
  for (const link of value.wikilinks) {
    const parsed = parseWikilink(link);
    if (parsed === null) return null;
    wikilinks.push(parsed);
  }
  const sections: ComputeTocEntry[] = [];
  for (const section of value.sections) {
    const parsed = parseTocEntry(section);
    if (parsed === null) return null;
    sections.push(parsed);
  }
  return { plainText, excerpt, inlineTags, wikilinks, sections };
}

export type GardenHastPropertyValue =
  | string
  | number
  | boolean
  | null
  | readonly (string | number | boolean)[];

export interface GardenHastNode {
  readonly type: string;
  readonly tagName?: string | undefined;
  readonly properties?: Readonly<Record<string, GardenHastPropertyValue>> | undefined;
  readonly value?: string | undefined;
  readonly children?: readonly GardenHastNode[] | undefined;
}

export interface GardenHighlightOutput {
  readonly hast: {
    readonly type?: string | undefined;
    readonly children: readonly GardenHastNode[];
  } | null;
}

const MAX_HAST_DEPTH = 16;
const FORBIDDEN_HAST_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function parseHastPropertyValue(value: unknown): {
  readonly ok: true;
  readonly value: GardenHastPropertyValue;
} | { readonly ok: false } {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return { ok: true, value };
  }
  if (!Array.isArray(value)) return { ok: false };
  const items: (string | number | boolean)[] = [];
  for (const item of value) {
    if (
      typeof item === "string" ||
      typeof item === "boolean" ||
      (typeof item === "number" && Number.isFinite(item))
    ) {
      items.push(item);
      continue;
    }
    return { ok: false };
  }
  return { ok: true, value: items };
}

function parseHastProperties(
  value: unknown,
): Readonly<Record<string, GardenHastPropertyValue>> | null {
  if (!isPlainRecord(value)) return null;
  const out: Record<string, GardenHastPropertyValue> = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_HAST_KEYS.has(key) || !Object.hasOwn(value, key)) return null;
    const raw = value[key];
    if (raw === undefined) continue;
    const parsed = parseHastPropertyValue(raw);
    if (!parsed.ok) return null;
    out[key] = parsed.value;
  }
  return out;
}

function parseHastNode(value: unknown, depth: number): GardenHastNode | null {
  if (depth > MAX_HAST_DEPTH || !isPlainRecord(value)) return null;
  if (!Object.hasOwn(value, "type") || typeof value.type !== "string") return null;

  let tagName: string | undefined;
  if (Object.hasOwn(value, "tagName") && value.tagName !== undefined) {
    if (typeof value.tagName !== "string") return null;
    tagName = value.tagName;
  }

  let nodeValue: string | undefined;
  if (Object.hasOwn(value, "value") && value.value !== undefined) {
    if (typeof value.value !== "string") return null;
    nodeValue = value.value;
  }

  let properties: Readonly<Record<string, GardenHastPropertyValue>> | undefined;
  if (Object.hasOwn(value, "properties") && value.properties !== undefined) {
    const parsedProps = parseHastProperties(value.properties);
    if (parsedProps === null) return null;
    properties = parsedProps;
  }

  let children: GardenHastNode[] | undefined;
  if (Object.hasOwn(value, "children") && value.children !== undefined) {
    if (!Array.isArray(value.children)) return null;
    if (depth >= MAX_HAST_DEPTH) return null;
    children = [];
    for (const item of value.children) {
      const parsedChild = parseHastNode(item, depth + 1);
      if (parsedChild === null) return null;
      children.push(parsedChild);
    }
  }

  return {
    type: value.type,
    ...(tagName !== undefined ? { tagName } : {}),
    ...(properties !== undefined ? { properties } : {}),
    ...(nodeValue !== undefined ? { value: nodeValue } : {}),
    ...(children !== undefined ? { children } : {}),
  };
}

export function guardGardenHighlightOutput(value: unknown): GardenHighlightOutput | null {
  if (!isPlainRecord(value)) return null;
  if (!Object.hasOwn(value, "hast")) return null;
  if (value.hast === null) return { hast: null };
  if (!isPlainRecord(value.hast) || !Object.hasOwn(value.hast, "children")) return null;
  if (!Array.isArray(value.hast.children)) return null;
  let rootType: string | undefined;
  if (Object.hasOwn(value.hast, "type") && value.hast.type !== undefined) {
    if (typeof value.hast.type !== "string") return null;
    rootType = value.hast.type;
  }
  const children: GardenHastNode[] = [];
  for (const child of value.hast.children) {
    const parsedChild = parseHastNode(child, 1);
    if (parsedChild === null) return null;
    children.push(parsedChild);
  }
  return {
    hast: {
      ...(rootType !== undefined ? { type: rootType } : {}),
      children,
    },
  };
}
