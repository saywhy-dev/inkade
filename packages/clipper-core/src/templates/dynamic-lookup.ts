export interface DynamicLookupContext {
  readonly doc?: Document | null | undefined;
  readonly htmlSnapshot?: string | undefined;
  readonly schemaOrgData?: unknown;
}

const MAX_DYNAMIC_MATCHES = 100;
const MAX_DYNAMIC_TEXT_CHARS = 4000;
const MAX_DYNAMIC_HTML_CHARS = 20_000;

function getNestedValue(target: unknown, dottedPath: string): unknown {
  if (!target || typeof target !== "object") return undefined;
  let curr: unknown = target;
  for (const part of dottedPath.split(".").filter(Boolean)) {
    if (curr === null || curr === undefined) return undefined;
    if (Array.isArray(curr)) {
      const idx = Number.parseInt(part, 10);
      curr = !Number.isNaN(idx) ? curr[idx] : (curr[0] as Record<string, unknown> | undefined)?.[part];
      continue;
    }
    if (typeof curr === "object") {
      curr = (curr as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return curr;
}

function readMetaContent(doc: Document, metaKey: string): string {
  if (!metaKey) return "";
  try {
    // Attribute comparison avoids selector escaping issues and CSS selector injection.
    for (const el of doc.querySelectorAll("meta[name], meta[property]")) {
      if (el.getAttribute("name") === metaKey || el.getAttribute("property") === metaKey) {
        return el.getAttribute("content")?.trim().slice(0, MAX_DYNAMIC_TEXT_CHARS) ?? "";
      }
    }
  } catch {
    // intentional-fallback: best-effort parse failed; empty string is a safe fallback
    return "";
  }
  return "";
}

function flattenSchemaItems(schemaData: unknown): unknown[] {
  if (!schemaData) return [];
  if (Array.isArray(schemaData)) {
    return schemaData.flatMap((entry) => flattenSchemaItems(entry));
  }
  if (typeof schemaData === "object") {
    const record = schemaData as Record<string, unknown>;
    if (Array.isArray(record["@graph"])) {
      return [record, ...flattenSchemaItems(record["@graph"])];
    }
    return [record];
  }
  return [];
}

function resolveSchemaLookup(schemaData: unknown, rawPath: string): unknown {
  const schemaItems = flattenSchemaItems(schemaData);
  const typedMatch = /^@([^.]+)\.(.+)$/.exec(rawPath);
  if (typedMatch) {
    const [, rawTargetType, nestedPath] = typedMatch;
    if (!rawTargetType || !nestedPath) return "";
    const targetType = rawTargetType.toLowerCase();
    for (const item of schemaItems) {
      if (!item || typeof item !== "object") continue;
      const rawType = (item as Record<string, unknown>)["@type"];
      const types = Array.isArray(rawType) ? rawType : rawType ? [rawType] : [];
      if (types.some((t) => String(t).toLowerCase() === targetType)) {
        const val = getNestedValue(item, nestedPath);
        if (val !== undefined) return val;
      }
    }
    return "";
  }
  for (const item of schemaItems) {
    const val = getNestedValue(item, rawPath);
    if (val !== undefined) return val;
  }
  return "";
}

function decodeHtmlText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function readMetaContentFromHtml(html: string, metaKey: string): string {
  if (!html || !metaKey) return "";
  const metaRe = /<meta\b[^>]*>/gi;
  for (const match of html.matchAll(metaRe)) {
    const tag = match[0];
    const name = /\b(?:name|property)=["']([^"']+)["']/i.exec(tag)?.[1];
    if (name === metaKey) {
      const content = /\bcontent=["']([^"']*)["']/i.exec(tag)?.[1];
      if (content !== undefined) return decodeHtmlText(content).slice(0, MAX_DYNAMIC_TEXT_CHARS);
    }
  }
  return "";
}

function querySimpleSelectorFromHtml(
  html: string,
  css: string,
  innerHtmlOnly: boolean,
): unknown {
  if (!html || !css) return "";
  const classMatch = /^([a-z][a-z0-9-]*)?\.([a-zA-Z0-9_-]+)$/.exec(css);
  const idMatch = /^([a-z][a-z0-9-]*)?#([a-zA-Z0-9_-]+)$/.exec(css);
  const tagPattern = (classMatch?.[1] ?? idMatch?.[1] ?? "[a-z][a-z0-9-]*").toLowerCase();
  let pattern: RegExp | null = null;
  if (classMatch) {
    const rawClass = classMatch[2];
    if (rawClass === undefined) return "";
    const cls = rawClass.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern = new RegExp(
      `<(${tagPattern})\\b[^>]*\\bclass=["'][^"']*\\b${cls}\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/\\1>`,
      "gi",
    );
  } else if (idMatch) {
    const rawId = idMatch[2];
    if (rawId === undefined) return "";
    const id = rawId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern = new RegExp(
      `<(${tagPattern})\\b[^>]*\\bid=["']${id}["'][^>]*>([\\s\\S]*?)<\\/\\1>`,
      "gi",
    );
  }
  if (!pattern) return "";
  const hits: string[] = [];
  for (const match of html.matchAll(pattern)) {
    if (hits.length >= MAX_DYNAMIC_MATCHES) break;
    const rawInner = match[2] ?? "";
    if (innerHtmlOnly) {
      return rawInner.trim().slice(0, MAX_DYNAMIC_HTML_CHARS);
    }
    const text = decodeHtmlText(rawInner).slice(0, MAX_DYNAMIC_TEXT_CHARS);
    if (text) hits.push(text);
  }
  if (innerHtmlOnly) return "";
  return hits.length <= 1 ? (hits[0] ?? "") : hits;
}

/** Resolves `selector:`, `selectorHtml:`, `meta:`, and `schema:` expressions against DOM/schema context. */
export function resolveDynamicLookup(expr: string, ctx?: DynamicLookupContext): unknown {
  if (!ctx) return "";
  const trimmed = expr.trim();
  if (trimmed.startsWith("selector:")) {
    const css = trimmed.slice("selector:".length).trim();
    if (!css) return "";
    if (ctx.doc) {
      try {
        const texts = Array.from(ctx.doc.querySelectorAll(css))
          .slice(0, MAX_DYNAMIC_MATCHES)
          .map((el) => (el.textContent ?? "").trim().slice(0, MAX_DYNAMIC_TEXT_CHARS));
        return texts.length <= 1 ? (texts[0] ?? "") : texts.filter(Boolean);
      } catch {
        // intentional-fallback: best-effort parse failed; empty string is a safe fallback
        return "";
      }
    }
    if (ctx.htmlSnapshot) {
      return querySimpleSelectorFromHtml(ctx.htmlSnapshot, css, false);
    }
    return "";
  }
  if (trimmed.startsWith("selectorHtml:")) {
    const css = trimmed.slice("selectorHtml:".length).trim();
    if (!css) return "";
    if (ctx.doc) {
      try {
        return ctx.doc.querySelector(css)?.innerHTML?.trim().slice(0, MAX_DYNAMIC_HTML_CHARS) ?? "";
      } catch {
        // intentional-fallback: best-effort parse failed; empty string is a safe fallback
        return "";
      }
    }
    if (ctx.htmlSnapshot) {
      return querySimpleSelectorFromHtml(ctx.htmlSnapshot, css, true);
    }
    return "";
  }
  if (trimmed.startsWith("meta:")) {
    const key = trimmed.slice("meta:".length).trim();
    if (ctx.doc) return readMetaContent(ctx.doc, key);
    if (ctx.htmlSnapshot) return readMetaContentFromHtml(ctx.htmlSnapshot, key);
    return "";
  }
  if (trimmed.startsWith("schema:")) {
    return resolveSchemaLookup(ctx.schemaOrgData, trimmed.slice("schema:".length).trim());
  }
  return "";
}
