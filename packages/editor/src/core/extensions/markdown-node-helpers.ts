import type { Editor, JSONContent, MarkdownRendererHelpers, Node as PmNode } from "@tiptap/react";

/**
 * Type-safe attribute/token readers shared across TipTap node & mark extensions
 * to avoid repeating loose `as { ... }` casts on serialized attrs and tokens.
 */
export function readStringAttr(
  attrs: Record<string, unknown> | undefined | null,
  key: string,
  fallback = "",
): string {
  const raw = attrs?.[key];
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return fallback;
}

export function readOptionalStringAttr(
  attrs: Record<string, unknown> | undefined | null,
  key: string,
): string | null {
  const raw = attrs?.[key];
  if (typeof raw !== "string") return null;
  return raw;
}

export function readBooleanAttr(
  attrs: Record<string, unknown> | undefined | null,
  key: string,
  fallback = false,
): boolean {
  const raw = attrs?.[key];
  if (typeof raw === "boolean") return raw;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return fallback;
}

export function readNumberAttr(
  attrs: Record<string, unknown> | undefined | null,
  key: string,
): number | null {
  const raw = attrs?.[key];
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim() !== "") {
    const num = Number(raw);
    if (Number.isFinite(num)) return num;
  }
  return null;
}

export function readTokenRecord(token: unknown): Record<string, unknown> {
  return token && typeof token === "object" ? (token as Record<string, unknown>) : {};
}

export function readTokenString(token: unknown, key: string, fallback = ""): string {
  const raw = readTokenRecord(token)[key];
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return fallback;
}

export function readTokenBoolean(token: unknown, key: string, fallback = false): boolean {
  const raw = readTokenRecord(token)[key];
  return typeof raw === "boolean" ? raw : fallback;
}

/**
 * Renders child nodes via TipTap's Markdown renderer helper cleanly when nodes come from JSONContent or PMNode.
 */
export function renderMarkdownChildren(
  node: JSONContent | PmNode,
  helpers: MarkdownRendererHelpers,
): string {
  return helpers.renderChildren(node as never);
}

export interface DefineFencedBlockExtensionConfig<TAttrs extends Record<string, unknown>> {
  readonly fenceLang: string;
  readonly nodeName: string;
  readonly parsePayload: (rawBody: string) => TAttrs;
  readonly serializePayload: (attrs: Record<string, unknown>) => string;
}

/**
 * Shared fenced-block parser/serializer helper for custom `\`\`\`inkade-...` TipTap blocks.
 */
export function buildFencedBlockMarkdownHandlers<TAttrs extends Record<string, unknown>>(
  config: DefineFencedBlockExtensionConfig<TAttrs>,
): {
  readonly start: (src: string) => number;
  readonly matchFence: (src: string) => { readonly raw: string; readonly attrs: TAttrs } | undefined;
  readonly renderMarkdown: (attrs: Record<string, unknown> | undefined) => string;
} {
  const startMarker = `\`\`\`${config.fenceLang}`;
  const escapedLang = config.fenceLang.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const blockRegex = new RegExp(`^\`\`\`${escapedLang}[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n\`\`\`(?:\\r?\\n+|$)`);

  return {
    start: (src: string) => src.indexOf(startMarker),
    matchFence: (src: string) => {
      const match = blockRegex.exec(src);
      if (!match) return undefined;
      return {
        raw: match[0],
        attrs: config.parsePayload(match[1] ?? ""),
      };
    },
    renderMarkdown: (attrs: Record<string, unknown> | undefined) => {
      const body = config.serializePayload(attrs ?? {}).trimEnd();
      return `\`\`\`${config.fenceLang}\n${body}\n\`\`\`\n`;
    },
  };
}

export function setCursorIntoNode(editor: Editor, pos: number): void {
  editor.chain().focus().setTextSelection(Math.min(pos + 1, editor.state.doc.content.size)).run();
}
