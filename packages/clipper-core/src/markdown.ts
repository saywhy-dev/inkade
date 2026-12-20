import TurndownService from "turndown";
import { pickBestSrcsetCandidate } from "./dom-utils.ts";
import {
  decodeHtmlEntities,
  sanitizeMarkdownTitle,
  sanitizeMarkdownUrl,
} from "./html-safety.ts";

function getChildrenArray(node: Node): Element[] {
  const result: Element[] = [];
  const children = node.childNodes;
  if (!children) return result;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child && child.nodeType === 1) {
      result.push(child as Element);
    }
  }
  return result;
}

function findDescendantsByTags(root: Node, tags: ReadonlySet<string>): Element[] {
  const found: Element[] = [];
  const walk = (current: Node) => {
    const children = getChildrenArray(current);
    for (const child of children) {
      if (tags.has(child.nodeName.toUpperCase())) {
        found.push(child);
      }
      walk(child);
    }
  };
  walk(root);
  return found;
}

function findFirstDescendantByTag(root: Node, tagUpper: string): Element | null {
  const children = getChildrenArray(root);
  for (const child of children) {
    if (child.nodeName.toUpperCase() === tagUpper) {
      return child;
    }
    const nested = findFirstDescendantByTag(child, tagUpper);
    if (nested) return nested;
  }
  return null;
}

function extractCodeLanguage(el: Element): string {
  const targets = [el, el.parentElement].filter((x): x is Element => Boolean(x));
  for (const target of targets) {
    const dataLang =
      target.getAttribute("data-lang") ??
      target.getAttribute("data-language") ??
      target.getAttribute("data-code-lang");
    if (dataLang?.trim()) {
      return dataLang.trim().toLowerCase();
    }
    const cls = target.getAttribute("class");
    if (!cls) continue;
    const langMatch = /(?:language-|lang-|highlight-source-)([a-zA-Z0-9_+-]+)/.exec(cls);
    if (langMatch?.[1]) {
      return langMatch[1].toLowerCase();
    }
  }
  return "";
}

function escapeTableCell(raw: string): string {
  return raw
    .replace(/\r?\n+/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/\s+/g, " ")
    .trim();
}

function serializeHtmlTableToGfm(table: Element): string {
  const rows = findDescendantsByTags(table, new Set(["TR"]));
  if (rows.length === 0) return "";

  const matrix: string[][] = [];
  let maxCols = 0;

  for (const row of rows) {
    const cells = getChildrenArray(row).filter(
      (c) => c.nodeName.toUpperCase() === "TH" || c.nodeName.toUpperCase() === "TD",
    );
    if (cells.length === 0) continue;
    const values = cells.map((cell) => escapeTableCell(cell.textContent ?? ""));
    maxCols = Math.max(maxCols, values.length);
    matrix.push(values);
  }

  if (matrix.length === 0 || maxCols === 0) return "";

  const normalizedRows = matrix.map((cells) => {
    const padded = [...cells];
    while (padded.length < maxCols) padded.push("");
    return `| ${padded.join(" | ")} |`;
  });

  const separator = `| ${Array.from({ length: maxCols }, () => "---").join(" | ")} |`;
  const [headerRow, ...bodyRows] = normalizedRows;
  return `\n\n${[headerRow, separator, ...bodyRows].join("\n")}\n\n`;
}

function findLatexAnnotationText(root: Node): string {
  for (const el of findDescendantsByTags(root, new Set(["ANNOTATION"]))) {
    const encoding = el.getAttribute("encoding")?.toLowerCase();
    if (!encoding || encoding.includes("tex")) {
      const text = el.textContent?.trim();
      if (text) return text;
    }
  }
  return "";
}

function extractMathTexPayload(node: Node): { readonly tex: string; readonly display: boolean } | null {
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  const tag = el.nodeName.toUpperCase();

  if (tag === "SCRIPT") {
    const type = el.getAttribute("type")?.toLowerCase();
    if (type?.startsWith("math/tex")) {
      const tex = el.textContent?.trim();
      return tex ? { tex, display: type.includes("display") } : null;
    }
    return null;
  }

  const dataTex = el.getAttribute("data-tex") ?? el.getAttribute("data-latex");
  if (dataTex?.trim()) {
    const tex = dataTex.trim();
    const display =
      tag === "DIV" ||
      el.getAttribute("display") === "block" ||
      tex.includes("\\\\");
    return { tex, display };
  }

  const cls = el.getAttribute("class");
  if (cls && (/\bkatex-display\b/.test(cls) || /\bmjx-container\b/.test(cls))) {
    const annotation = findLatexAnnotationText(el);
    if (annotation) {
      return {
        tex: annotation,
        display: /\bkatex-display\b/.test(cls) || el.getAttribute("display") === "true",
      };
    }
  }

  if ((cls && /\bkatex\b/.test(cls)) || tag === "MATH") {
    const annotation = findLatexAnnotationText(el);
    if (annotation) {
      const parentCls = el.parentElement?.getAttribute("class");
      const isDisplay =
        el.getAttribute("display") === "block" ||
        Boolean(parentCls && /\bkatex-display\b/.test(parentCls));
      return { tex: annotation, display: isDisplay };
    }
  }

  return null;
}

function isBlankTrackingPixel(src: string | null): boolean {
  if (!src) return true;
  const trimmed = src.trim().toLowerCase();
  return (
    !trimmed ||
    trimmed === "about:blank" ||
    trimmed.startsWith("data:image/gif;base64,r0lgodlhaqabai")
  );
}

function isSpacerOrDataPlaceholder(src: string | null): boolean {
  if (!src) return true;
  const trimmed = src.trim().toLowerCase();
  return isBlankTrackingPixel(trimmed) || trimmed.startsWith("data:image/svg+xml");
}

function escapeMarkdownAlt(raw: string): string {
  return raw.replace(/[\r\n]+/g, " ").replace(/([[\]])/g, "\\$1").trim();
}

/**
 * Renders a sanitized `<a>` as a Markdown link, degrading unsafe destinations to plain text.
 * A page can never smuggle `javascript:` / `vbscript:` / `data:text/html` into the note.
 */
function renderSafeMarkdownLink(content: string, node: Element): string {
  const rawHref = node.getAttribute("href");
  const href = rawHref ? sanitizeMarkdownUrl(rawHref, "link") : null;
  const text = content.trim();
  if (!href) return text;
  if (!text) return href;
  const title = sanitizeMarkdownTitle(node.getAttribute("title"));
  return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`;
}

/** Resolves the effective image source of a lazy-loaded `<img>`, or `null` when unsafe. */
function resolveSafeImageSource(img: Element): string | null {
  const lazyCandidate =
    img.getAttribute("data-original") ??
    img.getAttribute("data-actualsrc") ??
    img.getAttribute("data-src") ??
    pickBestSrcsetCandidate(img.getAttribute("srcset"));
  const rawSrc = img.getAttribute("src");
  const src =
    lazyCandidate && (!rawSrc || isSpacerOrDataPlaceholder(rawSrc))
      ? lazyCandidate.trim()
      : (rawSrc?.trim() || lazyCandidate?.trim());
  if (!src || isBlankTrackingPixel(src)) return null;
  return sanitizeMarkdownUrl(src, "image");
}

/**
 * Creates a clean, MIT-licensed Turndown instance enhanced with GFM tables,
 * strikethrough, task lists, LaTeX/KaTeX math preservation, lazy/srcset images,
 * fenced code language detection, and figure captions.
 * Uses pure childNodes traversal so it works identically in Browser DOM, linkedom, and Turndown Domino.
 */
export function createInkadeTurndownService(): TurndownService {
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
    hr: "---",
  });

  td.addRule("inkadeMath", {
    filter(node) {
      return extractMathTexPayload(node) !== null;
    },
    replacement(_content, node) {
      const payload = extractMathTexPayload(node);
      if (!payload) return "";
      return payload.display ? `\n\n$$\n${payload.tex}\n$$\n\n` : `$${payload.tex}$`;
    },
  });

  td.remove(["script", "style", "noscript", "iframe", "template"]);

  td.addRule("inkadeStrikethrough", {
    filter(node) {
      const tag = node.nodeName.toUpperCase();
      return tag === "DEL" || tag === "S" || tag === "STRIKE";
    },
    replacement(content) {
      const trimmed = content.trim();
      return trimmed ? `~~${trimmed}~~` : "";
    },
  });

  td.addRule("inkadeTaskListCheckbox", {
    filter(node) {
      return (
        node.nodeName.toUpperCase() === "INPUT" &&
        (node as Element).getAttribute("type")?.toLowerCase() === "checkbox"
      );
    },
    replacement(_content, node) {
      const el = node as Element;
      const checked = el.hasAttribute("checked") || (el as HTMLInputElement).checked;
      return checked ? "[x] " : "[ ] ";
    },
  });

  td.addRule("inkadeFencedCodeBlock", {
    filter(node) {
      if (node.nodeName.toUpperCase() !== "PRE") return false;
      return Boolean(findFirstDescendantByTag(node, "CODE") || node.textContent);
    },
    replacement(_content, node) {
      const pre = node as Element;
      const codeEl = findFirstDescendantByTag(pre, "CODE") ?? pre;
      const lang = extractCodeLanguage(codeEl);
      const rawCode = (codeEl.textContent ?? "").replace(/\n+$/, "");
      const fence = rawCode.includes("```") ? "````" : "```";
      return `\n\n${fence}${lang}\n${rawCode}\n${fence}\n\n`;
    },
  });

  td.addRule("inkadeLink", {
    filter: "a",
    replacement(content, node) {
      return renderSafeMarkdownLink(content, node);
    },
  });

  td.addRule("inkadeImage", {
    filter: "img",
    replacement(_content, node) {
      const img = node as Element;
      const src = resolveSafeImageSource(img);
      if (!src) return "";
      const alt = escapeMarkdownAlt(img.getAttribute("alt") ?? "");
      const title = sanitizeMarkdownTitle(img.getAttribute("title"));
      return title ? `![${alt}](${src} "${title}")` : `![${alt}](${src})`;
    },
  });

  td.addRule("inkadeGfmTable", {
    filter(node) {
      if (node.nodeName.toUpperCase() !== "TABLE") return false;
      const nestedTables = findDescendantsByTags(node, new Set(["TABLE"]));
      return nestedTables.length === 0;
    },
    replacement(_content, node) {
      return serializeHtmlTableToGfm(node);
    },
  });

  td.addRule("inkadeFigure", {
    filter: "figure",
    replacement(content, node) {
      const caption = findFirstDescendantByTag(node, "FIGCAPTION")?.textContent?.trim();
      const cleaned = content.trim();
      if (!cleaned) return "";
      if (caption && !cleaned.includes(caption)) {
        return `\n\n${cleaned}\n\n*${caption}*\n\n`;
      }
      return `\n\n${cleaned}\n\n`;
    },
  });

  return td;
}

/**
 * Pure-JS HTML-to-Markdown fallback used only when the host document enforces
 * Trusted Types (`require-trusted-types-for 'script'`) and blocks Turndown's string parser.
 * Exported so the hardened URL allowlist is directly testable.
 */
export function fallbackTrustedTypesHtmlToMarkdown(html: string): string {
  let text = html
    .replace(/<(script|style|noscript|template|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  text = text
    .replace(/<pre\b[^>]*>\s*<code\b[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, (_m, code: string) => {
      return `\n\n\`\`\`\n${decodeHtmlEntities(code.replace(/<[^>]+>/g, "")).trim()}\n\`\`\`\n\n`;
    })
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => {
      const hashes = "#".repeat(Number(level));
      return `\n\n${hashes} ${inner.replace(/<[^>]+>/g, "").trim()}\n\n`;
    })
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
      const cleanLabel = label.replace(/<[^>]+>/g, "").trim();
      const safeHref = sanitizeMarkdownUrl(href, "link");
      if (!safeHref) return cleanLabel;
      return cleanLabel ? `[${cleanLabel}](${safeHref})` : safeHref;
    })
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const rawSrc = /\bsrc=["']([^"']+)["']/i.exec(tag)?.[1];
      const alt = /\balt=["']([^"']*)["']/i.exec(tag)?.[1] ?? "";
      const src = rawSrc ? sanitizeMarkdownUrl(rawSrc, "image") : null;
      return src ? `![${escapeMarkdownAlt(alt)}](${src})` : "";
    })
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, "**$2**")
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, "*$2*")
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
      const lines = inner
        .replace(/<[^>]+>/g, "")
        .trim()
        .split(/\r?\n/)
        .map((l) => `> ${l.trim()}`);
      return `\n\n${lines.join("\n")}\n\n`;
    })
    .replace(/<hr\b[^>]*\/?>/gi, "\n\n---\n\n")
    .replace(/<br\b[^>]*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|header|footer|ul|ol|tr|table)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");

  return decodeHtmlEntities(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function nodeToInkadeMarkdown(node: Node, service?: TurndownService): string {
  const td = service ?? createInkadeTurndownService();
  try {
    return td
      .turndown(node as unknown as TurndownService.Node)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return (node.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
  }
}

export function htmlToInkadeMarkdown(html: string): string {
  if (!html.trim()) return "";
  const td = createInkadeTurndownService();
  try {
    return td
      .turndown(html)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return fallbackTrustedTypesHtmlToMarkdown(html);
  }
}
