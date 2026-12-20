import { matchGlob } from "../glob.ts";
import { compileSafeRegex } from "../url-regex-pure.ts";
import { defineLiteralSet } from "../domain-literals.ts";

/**
 * Zod-free Clipper trigger matcher shared between full `@inkade/core` schemas and
 * lightweight `@inkade/core/clipper-lite` hosts (Clipper content scripts).
 */
export const MAX_CLIPPER_TRIGGER_URL_CHARS = 2048;

export const CLIPPER_TRIGGER_TYPES = /*#__PURE__*/ defineLiteralSet(["url-prefix", "glob", "regex", "schema-type"]);
export type ClipperTriggerType = (typeof CLIPPER_TRIGGER_TYPES.values)[number];

export interface ClipperTriggerInput {
  readonly type: ClipperTriggerType;
  readonly pattern: string;
}

/**
 * Matches a single ClipperTemplate trigger against a page URL and extracted Schema.org JSON-LD.
 */
export function matchClipperTrigger(
  trigger: ClipperTriggerInput,
  context: { readonly url: string; readonly schemaTypes?: readonly string[] | undefined },
): boolean {
  const pattern = trigger.pattern.trim();
  if (!pattern) return false;

  if (trigger.type === CLIPPER_TRIGGER_TYPES.byKey.UrlPrefix) {
    return context.url.toLowerCase().startsWith(pattern.toLowerCase());
  }
  if (trigger.type === CLIPPER_TRIGGER_TYPES.byKey.Glob) {
    return matchGlob(pattern, context.url);
  }
  if (trigger.type === CLIPPER_TRIGGER_TYPES.byKey.Regex) {
    if (context.url.length > MAX_CLIPPER_TRIGGER_URL_CHARS) return false;
    const re = compileSafeRegex(pattern, "i");
    if (!re) return false;
    return re.test(context.url);
  }
  if (trigger.type === CLIPPER_TRIGGER_TYPES.byKey.SchemaType) {
    const targetLower = pattern.toLowerCase();
    return (context.schemaTypes ?? []).some((t) => t.toLowerCase() === targetLower);
  }
  return false;
}
