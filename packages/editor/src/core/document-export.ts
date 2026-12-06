import {
  DOCX_MIME_TYPE,
  escapeHtml,
  INKADE_ARTIFACT_FENCE_LANG,
  INKADE_PENDING_FENCE_LANG,
  parseInkadeArtifactPayload,
  parseInkadePendingPayload,
  stripMarkdownSpeakerNotes,
  type InkadeArtifactFencePayload,
  type InkadePendingPayload,
  type ReaderFontFamilyPref,
  type ReaderFontSizePref,
  type ReaderMeasurePref,
  type ReaderPaperModePref,
} from "@inkade/core";
import { getInkadeLocale, t as translate } from "@inkade/i18n";
import { saveBlob } from "@inkade/ui";
import type { Element, ElementContent, Root as HastRoot } from "hast";
import { normalizeCalloutKind } from "../markdown/block-specs.ts";
import {
  buildStandaloneExportStylesheet,
  resolveSurfacePalette,
} from "./document-export-styles.ts";
import { createInkadeMarkdownHtmlProcessor } from "./markdown-pipeline.ts";

export interface StandaloneHtmlExportInput {
  readonly title: string;
  readonly bodyHtml?: string | undefined;
  readonly markdown?: string | undefined;
  readonly theme?: "light" | "dark" | undefined;
  readonly paperMode?: ReaderPaperModePref | undefined;
  readonly font?: ReaderFontFamilyPref | undefined;
  readonly fontSize?: ReaderFontSizePref | undefined;
  readonly measure?: ReaderMeasurePref | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly updatedAt?: string | undefined;
  readonly locale?: string | undefined;
  readonly untitledLabel?: string | undefined;
}

function getClassList(node: Element): string[] {
  const raw: unknown = node.properties["className"];
  if (Array.isArray(raw)) {
    return raw.map(String);
  }
  if (typeof raw === "string") {
    return raw.split(/\s+/).filter(Boolean);
  }
  return [];
}

function extractHastText(node: ElementContent): string {
  if (node.type === "text") return node.value;
  if (node.type === "element") return node.children.map(extractHastText).join("");
  return "";
}

function buildPendingExportElement(parsed: InkadePendingPayload): Element {
  const badgeText =
    parsed.status === "error"
      ? translate("inkadePending.badgeError")
      : parsed.status === "queued"
        ? translate("inkadePending.badgeQueued")
        : translate("inkadePending.exportBadge");
  const labelText = parsed.label || translate("inkadePending.defaultLabel");
  return {
    type: "element",
    tagName: "div",
    properties: {
      className: ["inkade-pending-card"],
      ...(parsed.id ? { "data-pending-id": parsed.id } : {}),
      "data-pending-status": parsed.status,
    },
    children: [
      {
        type: "element",
        tagName: "div",
        properties: { className: ["inkade-pending-header"] },
        children: [
          {
            type: "element",
            tagName: "span",
            properties: { className: ["inkade-pending-badge"] },
            children: [{ type: "text", value: badgeText }],
          },
          ...(parsed.id
            ? [
                {
                  type: "element",
                  tagName: "span",
                  properties: { className: ["inkade-pending-id"] },
                  children: [{ type: "text", value: parsed.id }],
                } satisfies Element,
              ]
            : []),
        ],
      },
      {
        type: "element",
        tagName: "div",
        properties: { className: ["inkade-pending-label"] },
        children: [{ type: "text", value: labelText }],
      },
    ],
  };
}

function buildArtifactExportElement(parsed: InkadeArtifactFencePayload): Element {
  const badgeText = translate("inkadeArtifact.fallbackBadge");
  const labelText = parsed.title || translate("inkadeArtifact.titleFallback");
  return {
    type: "element",
    tagName: "div",
    properties: {
      className: ["inkade-pending-card"],
      ...(parsed.id ? { "data-artifact-id": parsed.id } : {}),
    },
    children: [
      {
        type: "element",
        tagName: "div",
        properties: { className: ["inkade-pending-header"] },
        children: [
          {
            type: "element",
            tagName: "span",
            properties: { className: ["inkade-pending-badge"] },
            children: [{ type: "text", value: badgeText }],
          },
          ...(parsed.id
            ? [
                {
                  type: "element",
                  tagName: "span",
                  properties: { className: ["inkade-pending-id"] },
                  children: [{ type: "text", value: parsed.id }],
                } satisfies Element,
              ]
            : []),
        ],
      },
      {
        type: "element",
        tagName: "div",
        properties: { className: ["inkade-pending-label"] },
        children: [{ type: "text", value: labelText }],
      },
    ],
  };
}

function transformExportHastChildren(children: ElementContent[]): void {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child || child.type !== "element") continue;

    if (Array.isArray(child.children)) {
      transformExportHastChildren(child.children);
    }

    const rawCallout =
      child.properties["data-callout"] ?? child.properties["dataCallout"];
    if (child.tagName === "blockquote" && rawCallout) {
      const calloutType = normalizeCalloutKind(rawCallout);
      const rawTitle =
        child.properties["data-callout-title"] ?? child.properties["dataCalloutTitle"];
      const headerLabel =
        typeof rawTitle === "string" && rawTitle.trim().length > 0
          ? rawTitle.trim()
          : calloutType.toUpperCase();
      children[i] = {
        type: "element",
        tagName: "div",
        properties: {
          className: ["inkade-callout"],
          "data-callout-type": calloutType,
        },
        children: [
          {
            type: "element",
            tagName: "div",
            properties: { className: ["inkade-callout-header"] },
            children: [{ type: "text", value: headerLabel }],
          },
          {
            type: "element",
            tagName: "div",
            properties: { className: ["inkade-callout-body"] },
            children: child.children,
          },
        ],
      };
      continue;
    }

    if (child.tagName === "ul" && getClassList(child).includes("contains-task-list")) {
      child.properties["data-type"] = "taskList";
    }

    if (child.tagName === "li" && getClassList(child).includes("task-list-item")) {
      const checkbox = findCheckboxInput(child);
      if (checkbox) {
        child.properties["data-checked"] = String(Boolean(checkbox.properties["checked"]));
      }
    }

    if (child.tagName === "pre") {
      const codeNode = child.children.find(
        (n): n is Element => n.type === "element" && n.tagName === "code",
      );
      if (codeNode) {
        const langClass = getClassList(codeNode).find((c) => c.startsWith("language-"));
        if (langClass) {
          const lang = langClass.slice("language-".length);
          child.properties["data-language"] = lang;
          if (lang.toLowerCase() === INKADE_PENDING_FENCE_LANG) {
            children[i] = buildPendingExportElement(parseInkadePendingPayload(extractHastText(codeNode)));
            continue;
          }
          if (lang.toLowerCase() === INKADE_ARTIFACT_FENCE_LANG) {
            children[i] = buildArtifactExportElement(parseInkadeArtifactPayload(extractHastText(codeNode)));
            continue;
          }
        }
      }
    }

    if (child.tagName === "a") {
      const href = typeof child.properties["href"] === "string" ? child.properties["href"] : "";
      if (href.startsWith("wikilink:") || href.startsWith("ade-thread:")) {
        children[i] = {
          type: "element",
          tagName: "span",
          properties: { className: ["inkade-wikilink-pill"] },
          children: child.children,
        };
      }
    }
  }
}

function findCheckboxInput(node: Element): Element | null {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (child.tagName === "input" && child.properties["type"] === "checkbox") {
      return child;
    }
    const nested = findCheckboxInput(child);
    if (nested) return nested;
  }
  return null;
}

function rehypeInkadeExportElements(): (tree: HastRoot) => void {
  return (tree: HastRoot) => {
    transformExportHastChildren(tree.children as ElementContent[]);
  };
}

function encodeTextGreaterThan(html: string): string {
  let out = "";
  let inTag = false;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < html.length; i += 1) {
    const ch = html[i]!;
    if (inTag) {
      out += ch;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        inTag = false;
      }
      continue;
    }

    if (ch === "<") {
      inTag = true;
      out += ch;
    } else if (ch === ">") {
      out += "&gt;";
    } else {
      out += ch;
    }
  }

  return out;
}

/**
 * AST-backed Markdown-to-HTML exporter sharing remark plugins with `ArticleReader`
 * (`remark-parse` + `remark-gfm` + `remark-rehype` + `rehype-stringify`), neutralizing raw HTML.
 */
export function renderExportMarkdownToHtml(markdown: string): string {
  const processor = createInkadeMarkdownHtmlProcessor([rehypeInkadeExportElements]);
  const sanitizedMarkdown = stripMarkdownSpeakerNotes(markdown);
  const serialized = String(processor.processSync(sanitizedMarkdown));
  return encodeTextGreaterThan(serialized);
}

/**
 * Produces a complete, self-contained HTML5 document that opens identically offline
 * with Inkade callout/column/code/typography/sepia styling embedded.
 */
export function buildStandaloneDocumentHtml(input: StandaloneHtmlExportInput): string {
  const theme = input.theme ?? "light";
  const paperMode = input.paperMode ?? "default";
  const font = input.font ?? "sans";
  const fontSize = input.fontSize ?? "base";
  const measure = input.measure ?? "72ch";
  const locale = input.locale?.trim() || getInkadeLocale();
  const resolvedTitle = input.title || input.untitledLabel || translate("common.untitled");
  const palette = resolveSurfacePalette(theme, paperMode);
  const stylesheet = buildStandaloneExportStylesheet({ theme, palette, font, fontSize, measure });
  const bodyHtml =
    input.bodyHtml !== undefined
      ? input.bodyHtml
      : renderExportMarkdownToHtml(input.markdown ?? "");

  const metaItems: string[] = [];
  if (input.updatedAt) {
    metaItems.push(`<span>${escapeHtml(input.updatedAt)}</span>`);
  }
  if (input.tags && input.tags.length > 0) {
    metaItems.push(
      input.tags.map((tag) => `<span class="inkade-tag">#${escapeHtml(tag)}</span>`).join(" "),
    );
  }

  return `<!DOCTYPE html>
<html lang="${escapeHtml(locale)}" data-theme="${escapeHtml(theme)}" data-paper="${escapeHtml(paperMode)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(resolvedTitle)}</title>
  <style>
${stylesheet}
  </style>
</head>
<body>
  <main class="inkade-export-sheet">
    <header class="inkade-export-header">
      <h1 class="inkade-export-title">${escapeHtml(resolvedTitle)}</h1>
      ${metaItems.length > 0 ? `<div class="inkade-export-meta">${metaItems.join("")}</div>` : ""}
    </header>
    <article class="inkade-prose">
      ${bodyHtml}
    </article>
  </main>
</body>
</html>`;
}

export function triggerHtmlFileDownload(filename: string, html: string): void {
  const baseName = filename.trim() || translate("common.untitled");
  const safeName = baseName.endsWith(".html") ? baseName : `${baseName}.html`;
  saveBlob(new Blob([html], { type: "text/html;charset=utf-8" }), safeName);
}

export function triggerDocxFileDownload(filename: string, bytes: Uint8Array): void {
  const baseName = filename.trim() || translate("common.untitled");
  const safeName = baseName.endsWith(".docx") ? baseName : `${baseName}.docx`;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  saveBlob(new Blob([copy], { type: DOCX_MIME_TYPE }), safeName);
}
