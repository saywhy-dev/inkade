import { DOCUMENT_KINDS } from "../domain-constants-pure.ts";
import { defineLiteralSet } from "../domain-literals.ts";
import { ignoreExpectedError } from "../errors.ts";
import { isSafeGlobPattern } from "../glob.ts";
import { ID_PREFIXES, isPrefixedId, type SpaceId } from "../ids-pure.ts";
import { isSafeRegexPattern } from "../url-regex-pure.ts";
import { isPlainRecord } from "../utils/object.ts";
import { CLIPPER_TRIGGER_TYPES, type ClipperTriggerType } from "./trigger-matcher.ts";

/**
 * Zod-free Clipper template constants, types, strict validator, and Markdown codec
 * shared between full `@inkade/core` schemas and lightweight hosts
 * (`@inkade/core/pure`, `@inkade/core/clipper-lite`).
 */
export const CLIPPER_PROPERTY_TYPES = /*#__PURE__*/ defineLiteralSet([
  "text",
  "number",
  "boolean",
  "list",
  "date",
]);
export type ClipperPropertyType = (typeof CLIPPER_PROPERTY_TYPES.values)[number];

export const CLIPPER_TEMPLATE_BEHAVIORS = /*#__PURE__*/ defineLiteralSet([
  "create",
  "append-existing",
  "daily-only",
]);
export type ClipperTemplateBehavior = (typeof CLIPPER_TEMPLATE_BEHAVIORS.values)[number];

export interface ClipperTemplateTrigger {
  readonly type: ClipperTriggerType;
  readonly pattern: string;
}

export interface ClipperPropertyMapping {
  readonly key: string;
  readonly valueTemplate: string;
  readonly type: ClipperPropertyType;
}

export interface ClipperTemplate {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly priority: number;
  readonly triggers: ClipperTemplateTrigger[];
  readonly behavior: ClipperTemplateBehavior;
  readonly targetSpaceId?: SpaceId | "" | undefined;
  readonly titleTemplate: string;
  readonly contentTemplate: string;
  readonly tagsTemplate: string;
  readonly properties: ClipperPropertyMapping[];
  readonly appendToDaily: boolean;
  readonly dailyLineTemplate: string;
  readonly mirrorImages: boolean;
  readonly saveHtmlSnapshot: boolean;
}

export const CLIPPER_TEMPLATE_MARKER = "<!-- inkade-clipper-template:v1 -->";

const MIN_JSON_FENCE_LENGTH = 3;
const BACKTICK_RUN_RE = /`+/g;

function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const run of text.match(BACKTICK_RUN_RE) ?? []) {
    if (run.length > longest) longest = run.length;
  }
  return longest;
}

/**
 * Picks a JSON fence longer than any backtick run inside the payload, so a Clipper template whose
 * `contentTemplate` legitimately contains a ``` fenced code block can never terminate the fence early.
 */
function chooseJsonFence(payload: string): string {
  return "`".repeat(Math.max(MIN_JSON_FENCE_LENGTH, longestBacktickRun(payload) + 1));
}

/**
 * Extracts the JSON payload from the marker's ```json fence, honouring the exact fence length that was
 * written and requiring the closing fence to sit on its own line.
 */
function extractTemplateJsonPayload(contentMarkdown: string, markerIndex: number): string | null {
  const body = contentMarkdown.slice(markerIndex + CLIPPER_TEMPLATE_MARKER.length);
  const opening = /^\s*(`{3,})json[ \t]*\r?\n/.exec(body);
  const fence = opening?.[1];
  if (!fence) return null;
  const closingFence = `\n${fence}`;
  const payloadStart = opening[0].length;
  let searchFrom = payloadStart;
  while (searchFrom <= body.length) {
    const closingIndex = body.indexOf(closingFence, searchFrom);
    if (closingIndex === -1) return null;
    const afterFence = body.slice(closingIndex + closingFence.length);
    if (/^[ \t]*(?:\r?\n|$)/.test(afterFence)) {
      return body.slice(payloadStart, closingIndex);
    }
    searchFrom = closingIndex + 1;
  }
  return null;
}

function parseTrimmedString(raw: unknown, min: number, max: number): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < min || trimmed.length > max) return null;
  return trimmed;
}

function parseOptionalBoundedString(
  raw: unknown,
  max: number,
  fallback: string,
): string | null {
  if (raw === undefined) return fallback;
  if (typeof raw !== "string" || raw.length > max) return null;
  return raw;
}

function parseOptionalTrimmedString(
  raw: unknown,
  min: number,
  max: number,
  fallback: string,
): string | null {
  if (raw === undefined) return fallback;
  return parseTrimmedString(raw, min, max);
}

function parseOptionalBoolean(raw: unknown, fallback: boolean): boolean | null {
  if (raw === undefined) return fallback;
  return typeof raw === "boolean" ? raw : null;
}

function parseOptionalSafeInt(raw: unknown, fallback: number): number | null {
  if (raw === undefined) return fallback;
  return typeof raw === "number" && Number.isSafeInteger(raw) ? raw : null;
}

function parseTrigger(raw: unknown): ClipperTemplateTrigger | null {
  if (!isPlainRecord(raw)) return null;
  if (!CLIPPER_TRIGGER_TYPES.is(raw.type)) return null;
  const pattern = parseTrimmedString(raw.pattern, 1, 500);
  if (pattern === null) return null;
  if (raw.type === CLIPPER_TRIGGER_TYPES.byKey.Regex && !isSafeRegexPattern(pattern)) {
    return null;
  }
  if (raw.type === CLIPPER_TRIGGER_TYPES.byKey.Glob && !isSafeGlobPattern(pattern)) {
    return null;
  }
  return { type: raw.type, pattern };
}

function parseTriggers(raw: unknown): ClipperTemplateTrigger[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const out: ClipperTemplateTrigger[] = [];
  for (const item of raw) {
    const parsed = parseTrigger(item);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

function parseOptionalEnum<T extends string>(
  raw: unknown,
  set: { readonly is: (value: unknown) => value is T },
  fallback: T,
): T | null {
  if (raw === undefined) return fallback;
  return set.is(raw) ? raw : null;
}

function parsePropertyMapping(raw: unknown): ClipperPropertyMapping | null {
  if (!isPlainRecord(raw)) return null;
  const key = parseTrimmedString(raw.key, 1, 120);
  if (key === null) return null;
  if (typeof raw.valueTemplate !== "string" || raw.valueTemplate.length > 4000) return null;
  const type = parseOptionalEnum(raw.type, CLIPPER_PROPERTY_TYPES, "text");
  if (type === null) return null;
  return { key, valueTemplate: raw.valueTemplate, type };
}

function parseProperties(raw: unknown): ClipperPropertyMapping[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const out: ClipperPropertyMapping[] = [];
  for (const item of raw) {
    const parsed = parsePropertyMapping(item);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

function parseTargetSpaceId(
  raw: unknown,
): { readonly ok: true; readonly present: boolean; readonly value?: SpaceId | "" } | { readonly ok: false } {
  if (raw === undefined) return { ok: true, present: false };
  if (raw === "") return { ok: true, present: true, value: "" };
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (!isPrefixedId(ID_PREFIXES.space, trimmed)) return { ok: false };
  return { ok: true, present: true, value: trimmed };
}

/**
 * Pure Zod-free validator 1:1 equivalent to `clipperTemplateSchema.safeParse`.
 * Strips unknown keys, applies identical defaults and trim rules, and rejects unsafe regex/glob triggers.
 */
export function parseClipperTemplatePure(raw: unknown): ClipperTemplate | null {
  if (!isPlainRecord(raw)) return null;

  const id = parseTrimmedString(raw.id, 1, 120);
  const name = parseTrimmedString(raw.name, 1, 120);
  const description = parseOptionalBoundedString(raw.description, 500, "");
  const enabled = parseOptionalBoolean(raw.enabled, true);
  const priority = parseOptionalSafeInt(raw.priority, 0);
  const triggers = parseTriggers(raw.triggers);
  const behavior = parseOptionalEnum(raw.behavior, CLIPPER_TEMPLATE_BEHAVIORS, "create");
  const targetSpaceId = parseTargetSpaceId(raw.targetSpaceId);
  const titleTemplate = parseOptionalTrimmedString(raw.titleTemplate, 1, 500, "{{title}}");
  const contentTemplate =
    raw.contentTemplate === undefined
      ? "{{content}}"
      : typeof raw.contentTemplate === "string"
        ? raw.contentTemplate
        : null;
  const tagsTemplate = parseOptionalBoundedString(raw.tagsTemplate, 1000, "");
  const properties = parseProperties(raw.properties);
  const appendToDaily = parseOptionalBoolean(raw.appendToDaily, false);
  const dailyLineTemplate = parseOptionalBoundedString(
    raw.dailyLineTemplate,
    1000,
    "- [[{{title}}]] ({{url}})",
  );
  const mirrorImages = parseOptionalBoolean(raw.mirrorImages, true);
  const saveHtmlSnapshot = parseOptionalBoolean(raw.saveHtmlSnapshot, true);

  if (
    id === null ||
    name === null ||
    description === null ||
    enabled === null ||
    priority === null ||
    triggers === null ||
    behavior === null ||
    !targetSpaceId.ok ||
    titleTemplate === null ||
    contentTemplate === null ||
    tagsTemplate === null ||
    properties === null ||
    appendToDaily === null ||
    dailyLineTemplate === null ||
    mirrorImages === null ||
    saveHtmlSnapshot === null
  ) {
    return null;
  }

  return {
    id,
    name,
    description,
    enabled,
    priority,
    triggers,
    behavior,
    ...(targetSpaceId.present ? { targetSpaceId: targetSpaceId.value } : {}),
    titleTemplate,
    contentTemplate,
    tagsTemplate,
    properties,
    appendToDaily,
    dailyLineTemplate,
    mirrorImages,
    saveHtmlSnapshot,
  };
}

export function serializeClipperTemplateToDocumentTemplate(template: ClipperTemplate): {
  readonly name: string;
  readonly kind: "clip";
  readonly description: string;
  readonly contentMarkdown: string;
  readonly isDefaultDaily: false;
} {
  const safeJson = JSON.stringify(template, null, 2).replace(/-->/g, "--\\u003e");
  const jsonFence = chooseJsonFence(safeJson);
  return {
    name: `[Clipper] ${template.name}`.slice(0, 120),
    kind: "clip",
    description: template.description.slice(0, 500),
    contentMarkdown: `${CLIPPER_TEMPLATE_MARKER}\n${jsonFence}json\n${safeJson}\n${jsonFence}\n`,
    isDefaultDaily: false,
  };
}

export function parseClipperTemplateFromDocumentTemplate(
  docTemplate: { readonly kind: string; readonly contentMarkdown: string },
): ClipperTemplate | null {
  if (docTemplate.kind !== DOCUMENT_KINDS.byKey.Clip) return null;
  const markerIndex = docTemplate.contentMarkdown.indexOf(CLIPPER_TEMPLATE_MARKER);
  if (markerIndex === -1) return null;

  const jsonPayload = extractTemplateJsonPayload(docTemplate.contentMarkdown, markerIndex);
  if (jsonPayload === null) return null;

  try {
    const parsedJson = JSON.parse(jsonPayload) as unknown;
    return parseClipperTemplatePure(parsedJson);
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
}
