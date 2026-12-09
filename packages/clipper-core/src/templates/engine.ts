import {
  deduplicateTags,
  type ClipperTemplate,
  type SpaceId,
} from "@inkade/core/clipper-lite";
import { Liquid, type Context, type Emitter, type TagToken } from "liquidjs";
import { formatMarkdownBlockquote } from "../dom-utils.ts";
import type { ExtractedArticle, ExtractedHighlightAnchor } from "../extractor.ts";
import { registerInkadeLiquidFilters, stringifyTemplateValue } from "./filters.ts";
import { createLiquidSandboxOptions } from "./liquid-sandbox.ts";
import { prepareLiquidTemplate } from "./preprocessor.ts";
import {
  neutralizeRawHtmlTags,
  sanitizeInlineScalar,
  sanitizeLeadingFrontmatter,
  sanitizeMetadataUrl,
  sanitizeTemplateVariableMap,
  sanitizeVariableValue,
  sanitizeWikilinkScalar,
} from "./sanitize.ts";

export interface TemplateRenderContext {
  readonly article: ExtractedArticle;
  readonly doc?: Document | null | undefined;
  readonly selection?: ExtractedHighlightAnchor | null | undefined;
  readonly selectionMarkdown?: string | undefined;
  readonly highlights?: readonly {
    readonly quote: string;
    readonly color: string;
    readonly noteMarkdown?: string | undefined;
  }[] | undefined;
  readonly now?: Date | undefined;
}

export interface PendingAiPrompt {
  readonly placeholder: string;
  readonly prompt: string;
}

export interface RenderedClipPlan {
  readonly title: string;
  readonly contentMarkdown: string;
  readonly tags: readonly string[];
  readonly properties: Readonly<Record<string, unknown>>;
  readonly targetSpaceId?: SpaceId | "" | undefined;
  readonly appendToDaily: boolean;
  readonly dailyLine: string;
  readonly mirrorImages: boolean;
  readonly saveHtmlSnapshot: boolean;
  readonly pendingPrompts: readonly PendingAiPrompt[];
}

function formatHighlightsList(highlights: TemplateRenderContext["highlights"]): string {
  if (!highlights || highlights.length === 0) return "";
  return highlights
    .map((h) => {
      const quoteBlock = formatMarkdownBlockquote(h.quote);
      return h.noteMarkdown?.trim()
        ? `${quoteBlock}\n>\n> *${h.noteMarkdown.trim()}*`
        : quoteBlock;
    })
    .filter(Boolean)
    .join("\n\n");
}

export function buildBaseVariableMap(ctx: TemplateRenderContext): Record<string, unknown> {
  const now = ctx.now ?? new Date();
  const isoDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const timeStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

  return {
    title: sanitizeWikilinkScalar(ctx.article.title),
    url: sanitizeMetadataUrl(ctx.article.url),
    domain: sanitizeInlineScalar(ctx.article.meta.domain),
    author: sanitizeInlineScalar(ctx.article.meta.author ?? ""),
    published: sanitizeInlineScalar(ctx.article.meta.published ?? ""),
    description: sanitizeInlineScalar(ctx.article.meta.description ?? ctx.article.excerpt),
    excerpt: sanitizeInlineScalar(ctx.article.excerpt),
    site: sanitizeInlineScalar(ctx.article.meta.site ?? ctx.article.meta.domain),
    date: isoDate,
    time: timeStr,
    now: now.toISOString(),
    // Body payloads are already sanitized by the Markdown pipeline (URL allowlist + tag removal).
    content: ctx.article.markdown,
    selection: ctx.selectionMarkdown?.trim() || ctx.selection?.quote || "",
    highlights: formatHighlightsList(ctx.highlights),
    highlightList: (ctx.highlights ?? []).map((h) => h.quote),
    words: String(ctx.article.meta.wordCount ?? 0),
    image: sanitizeMetadataUrl(ctx.article.meta.image ?? ctx.article.imageUrls[0] ?? ""),
    images: [...ctx.article.imageUrls],
    extractor: sanitizeInlineScalar(ctx.article.extractor),
    ...sanitizeArticleVariables(ctx.article.variables),
  };
}

/** Adapter-provided variables are page-derived; sanitize their string leaves as block text. */
function sanitizeArticleVariables(
  variables: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(variables)) {
    out[key] = sanitizeVariableValue(value);
  }
  return out;
}

const PROMPT_COLLECTOR_KEY = "__inkadePromptsOut";

/**
 * Creates a sandboxed LiquidJS engine configured with all Inkade clipping filters
 * and the `inkade_prompt` deferred AI prompt tag.
 */
export function createInkadeLiquidEngine(): Liquid {
  const engine = new Liquid(
    createLiquidSandboxOptions({
      outputEscape: stringifyTemplateValue,
    }),
  );

  registerInkadeLiquidFilters(engine);
  const promptArgs = new WeakMap<TagToken, string>();

  engine.registerTag("inkade_prompt", {
    parse(tagToken: TagToken) {
      promptArgs.set(tagToken, tagToken.args.trim());
    },
    render(ctx: Context, emitter: Emitter) {
      const tokenRef = (this as { readonly token?: TagToken }).token;
      const rawArg = (tokenRef ? promptArgs.get(tokenRef) : undefined) ?? "";
      let promptText = rawArg;
      if (
        (rawArg.startsWith('"') && rawArg.endsWith('"')) ||
        (rawArg.startsWith("'") && rawArg.endsWith("'"))
      ) {
        promptText = rawArg.slice(1, -1).replace(/\\(.)/g, "$1");
      }
      promptText = promptText.trim();
      const prompts = ctx.globals[PROMPT_COLLECTOR_KEY] as PendingAiPrompt[] | undefined;
      const idx = prompts ? prompts.length : 0;
      const placeholder = `<!--inkade-ai-prompt:${idx}-->`;
      if (prompts) {
        prompts.push({ placeholder, prompt: promptText });
      }
      emitter.write(placeholder);
    },
  });

  return engine;
}

const sharedLiquidEngine = createInkadeLiquidEngine();

/**
 * Parses a template after Inkade shorthand rewriting and reports the Liquid syntax error, so a
 * malformed template can be rejected at save time instead of throwing during a clip.
 * Returns `null` for a syntactically valid (possibly empty) template.
 */
export function validateLiquidTemplateSyntax(template: string): string | null {
  if (!template.trim()) return null;
  try {
    sharedLiquidEngine.parse(prepareLiquidTemplate(template).source);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Renders a Liquid template string against a flat variable dictionary (used by both server and clipper).
 * Every interpolated value is sanitized so page- or user-derived data can never inject raw
 * HTML tags or break a leading YAML frontmatter block in the produced Markdown.
 */
export function renderTemplateVariables(
  content: string,
  vars: Readonly<Record<string, unknown>>,
): string {
  const { source, dynamicScope } = prepareLiquidTemplate(content);
  const rendered: unknown = sharedLiquidEngine.parseAndRenderSync(source, {
    ...sanitizeTemplateVariableMap(vars),
    ...dynamicScope,
  });
  return sanitizeLeadingFrontmatter(stringifyTemplateValue(rendered));
}

/**
 * Parses an article's HTML snapshot into a detached Document when `DOMParser` is available
 * (browser / extension UI contexts) so `{{selector:...}}`, `{{selectorHtml:...}}`, and
 * `{{meta:...}}` work identically in Popup, SidePanel, Options, and background renders.
 */
export function parseArticleSnapshotDocument(htmlSnapshot?: string): Document | null {
  if (!htmlSnapshot?.trim() || typeof DOMParser === "undefined") return null;
  try {
    return new DOMParser().parseFromString(htmlSnapshot, "text/html");
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

function renderPreparedBlock(
  template: string,
  vars: Readonly<Record<string, unknown>>,
  ctx: TemplateRenderContext,
  resolvedDoc: Document | null,
  promptsOut: PendingAiPrompt[],
): string {
  const { source, dynamicScope } = prepareLiquidTemplate(template, {
    doc: resolvedDoc,
    htmlSnapshot: ctx.article.htmlSnapshot,
    schemaOrgData: ctx.article.meta.schemaOrgData,
  });
  const rendered: unknown = sharedLiquidEngine.parseAndRenderSync(
    source,
    { ...vars, ...dynamicScope },
    {
      globals: {
        [PROMPT_COLLECTOR_KEY]: promptsOut,
      },
    },
  );
  return stringifyTemplateValue(rendered);
}

function coercePropertyValue(
  rawText: string,
  type: "text" | "number" | "boolean" | "list" | "date",
): unknown {
  const trimmed = rawText.trim();
  if (type === "number") {
    const parsed = Number(trimmed.replace(/,/g, ""));
    return Number.isFinite(parsed) ? parsed : trimmed;
  }
  if (type === "boolean") {
    return trimmed === "true" || trimmed === "1" || trimmed === "yes";
  }
  if (type === "list") {
    return trimmed
      .split(/[,，\n]/)
      .map((s) => neutralizeRawHtmlTags(s).trim())
      .filter(Boolean);
  }
  if (type === "date") return sanitizeInlineScalar(trimmed);
  return neutralizeRawHtmlTags(trimmed).trim();
}

/**
 * Compiles a ClipperTemplate against an extracted page context using LiquidJS,
 * producing the ready-to-sync plan plus any pending AI prompt placeholders.
 */
export function renderClipTemplate(
  template: ClipperTemplate,
  ctx: TemplateRenderContext,
): RenderedClipPlan {
  const vars = buildBaseVariableMap(ctx);
  const promptsOut: PendingAiPrompt[] = [];
  const resolvedDoc = ctx.doc ?? parseArticleSnapshotDocument(ctx.article.htmlSnapshot);

  const title = sanitizeWikilinkScalar(
    renderPreparedBlock(template.titleTemplate, vars, ctx, resolvedDoc, promptsOut).trim() ||
      ctx.article.title,
  );
  const resolvedVars = { ...vars, title };
  const contentMarkdown = sanitizeLeadingFrontmatter(
    renderPreparedBlock(template.contentTemplate, resolvedVars, ctx, resolvedDoc, promptsOut),
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const tagsRaw = renderPreparedBlock(template.tagsTemplate, resolvedVars, ctx, resolvedDoc, promptsOut);
  const tags = deduplicateTags(tagsRaw.split(/[,，\n]/).map((tag) => sanitizeInlineScalar(tag)));

  const properties: Record<string, unknown> = {};
  for (const prop of template.properties) {
    const evaluated = renderPreparedBlock(prop.valueTemplate, resolvedVars, ctx, resolvedDoc, promptsOut);
    if (evaluated.trim().length > 0) {
      properties[prop.key] = coercePropertyValue(evaluated, prop.type);
    }
  }

  const dailyLine = sanitizeInlineScalar(
    renderPreparedBlock(template.dailyLineTemplate, resolvedVars, ctx, resolvedDoc, promptsOut).trim(),
  );

  return {
    title,
    contentMarkdown,
    tags,
    properties,
    targetSpaceId: template.targetSpaceId,
    appendToDaily: template.appendToDaily,
    dailyLine,
    mirrorImages: template.mirrorImages,
    saveHtmlSnapshot: template.saveHtmlSnapshot,
    pendingPrompts: promptsOut,
  };
}
