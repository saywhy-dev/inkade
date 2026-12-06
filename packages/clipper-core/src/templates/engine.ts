import {
  deduplicateTags,
  type ClipperTemplate,
  type SpaceId,
} from "@inkade/core";
import { Liquid, type Context, type Emitter, type TagToken } from "liquidjs";
import { formatMarkdownBlockquote } from "../dom-utils.ts";
import type { ExtractedArticle, ExtractedHighlightAnchor } from "../extractor.ts";
import { registerInkadeLiquidFilters, stringifyTemplateValue } from "./filters.ts";
import { prepareLiquidTemplate } from "./preprocessor.ts";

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
    title: ctx.article.title,
    url: ctx.article.url,
    domain: ctx.article.meta.domain,
    author: ctx.article.meta.author ?? "",
    published: ctx.article.meta.published ?? "",
    description: ctx.article.meta.description ?? ctx.article.excerpt,
    excerpt: ctx.article.excerpt,
    site: ctx.article.meta.site ?? ctx.article.meta.domain,
    date: isoDate,
    time: timeStr,
    now: now.toISOString(),
    content: ctx.article.markdown,
    selection: ctx.selectionMarkdown?.trim() || ctx.selection?.quote || "",
    highlights: formatHighlightsList(ctx.highlights),
    highlightList: (ctx.highlights ?? []).map((h) => h.quote),
    words: String(ctx.article.meta.wordCount ?? 0),
    image: ctx.article.meta.image ?? ctx.article.imageUrls[0] ?? "",
    images: [...ctx.article.imageUrls],
    extractor: ctx.article.extractor,
    transcript: ctx.article.variables.transcript ?? "",
    adapter: ctx.article.variables.adapter ?? "",
    ...ctx.article.variables,
  };
}

const PROMPT_COLLECTOR_KEY = "__inkadePromptsOut";

/**
 * Creates a sandboxed LiquidJS engine configured with all Inkade clipping filters
 * and the `inkade_prompt` deferred AI prompt tag.
 */
export function createInkadeLiquidEngine(): Liquid {
  const engine = new Liquid({
    ownPropertyOnly: true,
    jsTruthy: true,
    strictFilters: false,
    strictVariables: false,
    parseLimit: 1_000_000,
    renderLimit: 5000,
    memoryLimit: 50_000_000,
    outputEscape: stringifyTemplateValue,
  });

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
 * Renders a Liquid template string against a flat variable dictionary (used by both server and clipper).
 */
export function renderTemplateVariables(
  content: string,
  vars: Readonly<Record<string, unknown>>,
): string {
  const { source, dynamicScope } = prepareLiquidTemplate(content);
  const rendered: unknown = sharedLiquidEngine.parseAndRenderSync(source, {
    ...vars,
    ...dynamicScope,
  });
  return stringifyTemplateValue(rendered);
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
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return trimmed;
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

  const title =
    renderPreparedBlock(template.titleTemplate, vars, ctx, resolvedDoc, promptsOut).trim() ||
    ctx.article.title.trim();
  const resolvedVars = { ...vars, title };
  const contentMarkdown = renderPreparedBlock(
    template.contentTemplate,
    resolvedVars,
    ctx,
    resolvedDoc,
    promptsOut,
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const tagsRaw = renderPreparedBlock(template.tagsTemplate, resolvedVars, ctx, resolvedDoc, promptsOut);
  const tags = deduplicateTags(tagsRaw.split(/[,，\n]/));

  const properties: Record<string, unknown> = {};
  for (const prop of template.properties) {
    const evaluated = renderPreparedBlock(prop.valueTemplate, resolvedVars, ctx, resolvedDoc, promptsOut);
    if (evaluated.trim().length > 0) {
      properties[prop.key] = coercePropertyValue(evaluated, prop.type);
    }
  }

  const dailyLine = renderPreparedBlock(
    template.dailyLineTemplate,
    resolvedVars,
    ctx,
    resolvedDoc,
    promptsOut,
  ).trim();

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
