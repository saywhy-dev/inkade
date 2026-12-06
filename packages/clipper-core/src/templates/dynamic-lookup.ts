export interface DynamicLookupContext {
  readonly doc?: Document | null | undefined;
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
    const targetType = typedMatch[1]!.toLowerCase();
    const nestedPath = typedMatch[2]!;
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

/** Resolves `selector:`, `selectorHtml:`, `meta:`, and `schema:` expressions against DOM/schema context. */
export function resolveDynamicLookup(expr: string, ctx?: DynamicLookupContext): unknown {
  if (!ctx) return "";
  const trimmed = expr.trim();
  if (trimmed.startsWith("selector:") && ctx.doc) {
    const css = trimmed.slice("selector:".length).trim();
    if (!css) return "";
    try {
      const texts = Array.from(ctx.doc.querySelectorAll(css))
        .slice(0, MAX_DYNAMIC_MATCHES)
        .map((el) => (el.textContent ?? "").trim().slice(0, MAX_DYNAMIC_TEXT_CHARS));
      return texts.length <= 1 ? (texts[0] ?? "") : texts.filter(Boolean);
    } catch {
      return "";
    }
  }
  if (trimmed.startsWith("selectorHtml:") && ctx.doc) {
    const css = trimmed.slice("selectorHtml:".length).trim();
    if (!css) return "";
    try {
      return ctx.doc.querySelector(css)?.innerHTML?.trim().slice(0, MAX_DYNAMIC_HTML_CHARS) ?? "";
    } catch {
      return "";
    }
  }
  if (trimmed.startsWith("meta:") && ctx.doc) {
    return readMetaContent(ctx.doc, trimmed.slice("meta:".length).trim());
  }
  if (trimmed.startsWith("schema:")) {
    return resolveSchemaLookup(ctx.schemaOrgData, trimmed.slice("schema:".length).trim());
  }
  return "";
}
