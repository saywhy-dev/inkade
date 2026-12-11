import { z } from "zod";
import { isSafeGlobPattern, matchGlob } from "../glob.ts";
import { spaceIdSchema } from "../ids.ts";
import type {
  AdeThreadBinding,
  DocumentRecord,
  DocumentTemplate,
  EntityCommentRecord,
} from "../types/index.ts";
import { compileSafeRegex, isSafeRegexPattern } from "../url.ts";

export const MAX_CLIPPER_TRIGGER_URL_CHARS = 2048;

export const CLIPPER_TRIGGER_TYPES = ["url-prefix", "glob", "regex", "schema-type"] as const;
export type ClipperTriggerType = (typeof CLIPPER_TRIGGER_TYPES)[number];
export const clipperTriggerTypeSchema = z.enum(CLIPPER_TRIGGER_TYPES);

export const CLIPPER_PROPERTY_TYPES = ["text", "number", "boolean", "list", "date"] as const;
export type ClipperPropertyType = (typeof CLIPPER_PROPERTY_TYPES)[number];
export const clipperPropertyTypeSchema = z.enum(CLIPPER_PROPERTY_TYPES);

export const CLIPPER_TEMPLATE_BEHAVIORS = ["create", "append-existing", "daily-only"] as const;
export type ClipperTemplateBehavior = (typeof CLIPPER_TEMPLATE_BEHAVIORS)[number];
export const clipperTemplateBehaviorSchema = z.enum(CLIPPER_TEMPLATE_BEHAVIORS);

export const clipperTemplateTriggerSchema = z
  .object({
    type: clipperTriggerTypeSchema,
    pattern: z.string().trim().min(1).max(500),
  })
  .superRefine((trigger, ctx) => {
    if (trigger.type === "regex" && !isSafeRegexPattern(trigger.pattern)) {
      ctx.addIssue({
        code: "custom",
        message: "Regex trigger is too complex to evaluate safely",
        path: ["pattern"],
      });
    }
    if (trigger.type === "glob" && !isSafeGlobPattern(trigger.pattern)) {
      ctx.addIssue({
        code: "custom",
        message: "Glob trigger is too complex to evaluate safely",
        path: ["pattern"],
      });
    }
  });
export type ClipperTemplateTrigger = z.infer<typeof clipperTemplateTriggerSchema>;

export const clipperPropertyMappingSchema = z.object({
  key: z.string().trim().min(1).max(120),
  valueTemplate: z.string().max(4000),
  type: clipperPropertyTypeSchema.default("text"),
});
export type ClipperPropertyMapping = z.infer<typeof clipperPropertyMappingSchema>;

export const clipperTemplateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).default(""),
  enabled: z.boolean().default(true),
  priority: z.number().int().default(0),
  triggers: z.array(clipperTemplateTriggerSchema).default([]),
  behavior: clipperTemplateBehaviorSchema.default("create"),
  targetSpaceId: spaceIdSchema.or(z.literal("")).optional(),
  titleTemplate: z.string().trim().min(1).max(500).default("{{title}}"),
  contentTemplate: z.string().default("{{content}}"),
  tagsTemplate: z.string().max(1000).default(""),
  properties: z.array(clipperPropertyMappingSchema).default([]),
  appendToDaily: z.boolean().default(false),
  dailyLineTemplate: z.string().max(1000).default("- [[{{title}}]] ({{url}})"),
  mirrorImages: z.boolean().default(true),
  saveHtmlSnapshot: z.boolean().default(true),
});
export type ClipperTemplate = z.infer<typeof clipperTemplateSchema>;

export const clipLookupQuerySchema = z.object({
  url: z.string().url(),
});
export type ClipLookupQuery = z.infer<typeof clipLookupQuerySchema>;

export interface ClipLookupResult {
  readonly found: boolean;
  readonly normalizedUrl: string;
  readonly document: DocumentRecord | null;
  readonly comments: readonly EntityCommentRecord[];
  readonly threadBindings: readonly AdeThreadBinding[];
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
  docTemplate: Pick<DocumentTemplate, "kind" | "contentMarkdown">,
): ClipperTemplate | null {
  if (docTemplate.kind !== "clip") return null;
  const markerIndex = docTemplate.contentMarkdown.indexOf(CLIPPER_TEMPLATE_MARKER);
  if (markerIndex === -1) return null;

  const jsonPayload = extractTemplateJsonPayload(docTemplate.contentMarkdown, markerIndex);
  if (jsonPayload === null) return null;

  try {
    const parsedJson = JSON.parse(jsonPayload) as unknown;
    const validated = clipperTemplateSchema.safeParse(parsedJson);
    return validated.success ? validated.data : null;
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

/**
 * Matches a single ClipperTemplate trigger against a page URL and extracted Schema.org JSON-LD.
 */
export function matchClipperTrigger(
  trigger: ClipperTemplateTrigger,
  context: { readonly url: string; readonly schemaTypes?: readonly string[] | undefined },
): boolean {
  const pattern = trigger.pattern.trim();
  if (!pattern) return false;

  if (trigger.type === "url-prefix") {
    return context.url.toLowerCase().startsWith(pattern.toLowerCase());
  }
  if (trigger.type === "glob") {
    return matchGlob(pattern, context.url);
  }
  if (trigger.type === "regex") {
    if (context.url.length > MAX_CLIPPER_TRIGGER_URL_CHARS) return false;
    const re = compileSafeRegex(pattern, "i");
    if (!re) return false;
    return re.test(context.url);
  }
  if (trigger.type === "schema-type") {
    const targetLower = pattern.toLowerCase();
    return (context.schemaTypes ?? []).some((t) => t.toLowerCase() === targetLower);
  }
  return false;
}
