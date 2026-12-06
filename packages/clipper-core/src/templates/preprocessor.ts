import { resolveDynamicLookup, type DynamicLookupContext } from "./dynamic-lookup.ts";
import { normalizeFilterSegmentForLiquid } from "./filters.ts";

export interface PreparedLiquidTemplate {
  readonly source: string;
  readonly dynamicScope: Record<string, unknown>;
}

const DYNAMIC_PREFIX_RE = /^(?:selectorHtml|selector|meta|schema):/;
const INLINE_DYNAMIC_TOKEN_RE = /\b(selectorHtml|selector|meta|schema):([^\s|"'=!<>&]+)/g;

function findQuoteEnd(input: string, quoteStart: number): number {
  const quote = input[quoteStart]!;
  for (let i = quoteStart + 1; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === "\\" && i + 1 < input.length) {
      i++;
      continue;
    }
    if (ch === quote) return i;
  }
  return input.length - 1;
}

/** Splits a Liquid expression on unquoted `|` pipe operators while respecting string literals. */
export function splitTopLevelPipes(expr: string): string[] {
  const parts: string[] = [];
  let curr = "";
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (ch === '"' || ch === "'") {
      const end = findQuoteEnd(expr, i);
      curr += expr.slice(i, end + 1);
      i = end;
      continue;
    }
    if (ch === "|") {
      parts.push(curr.trim());
      curr = "";
      continue;
    }
    curr += ch;
  }
  if (curr.trim() || parts.length > 0) parts.push(curr.trim());
  return parts;
}

function replaceInlineDynamicTokens(expr: string, registerDynamic: (raw: string) => string): string {
  let out = "";
  let cursor = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (ch === '"' || ch === "'") {
      out += expr.slice(cursor, i).replace(INLINE_DYNAMIC_TOKEN_RE, (full) => registerDynamic(full));
      const end = findQuoteEnd(expr, i);
      out += expr.slice(i, end + 1);
      i = end;
      cursor = end + 1;
    }
  }
  return out + expr.slice(cursor).replace(INLINE_DYNAMIC_TOKEN_RE, (full) => registerDynamic(full));
}

function normalizeOutputInner(inner: string, registerDynamic: (raw: string) => string): string {
  const trimmed = inner.trim();
  const promptMatch = /^(?:"((?:[^"\\]|\\.)+)"|'((?:[^'\\]|\\.)+)')(?:\s*\|([\s\S]+))?$/.exec(trimmed);
  if (promptMatch) {
    const literal = promptMatch[1] !== undefined ? `"${promptMatch[1]}"` : `'${promptMatch[2] ?? ""}'`;
    return `{% inkade_prompt ${literal} %}`;
  }
  const segments = splitTopLevelPipes(trimmed);
  const baseExpr = (segments[0] ?? "").trim();
  const normalizedBase = DYNAMIC_PREFIX_RE.test(baseExpr) ? registerDynamic(baseExpr) : baseExpr;
  const normalizedFilters = segments.slice(1).map((seg) => normalizeFilterSegmentForLiquid(seg)).filter(Boolean);
  return normalizedFilters.length > 0
    ? `{{ ${normalizedBase} | ${normalizedFilters.join(" | ")} }}`
    : `{{ ${normalizedBase} }}`;
}

function normalizeTagInner(
  inner: string,
  branchStack: Array<"if" | "unless">,
  registerDynamic: (raw: string) => string,
): string {
  const trimmed = inner.trim();
  if (trimmed.startsWith("if ")) {
    const cond = trimmed.slice(3).trim();
    if (cond.startsWith("!")) {
      branchStack.push("unless");
      return `{% unless ${replaceInlineDynamicTokens(cond.slice(1).trim(), registerDynamic)} %}`;
    }
    branchStack.push("if");
    return `{% if ${replaceInlineDynamicTokens(cond, registerDynamic)} %}`;
  }
  if (trimmed === "endif") {
    return (branchStack.pop() ?? "if") === "unless" ? "{% endunless %}" : "{% endif %}";
  }
  if (trimmed.startsWith("elsif ")) {
    return `{% elsif ${replaceInlineDynamicTokens(trimmed.slice(6).trim(), registerDynamic)} %}`;
  }
  if (trimmed.startsWith("unless ")) {
    branchStack.push("unless");
    return `{% unless ${replaceInlineDynamicTokens(trimmed.slice(7).trim(), registerDynamic)} %}`;
  }
  if (trimmed === "endunless") {
    branchStack.pop();
    return "{% endunless %}";
  }
  if (trimmed.startsWith("for ")) {
    const forMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\s+in\s+(.+)$/.exec(trimmed.slice(4).trim());
    if (forMatch) {
      const listExpr = forMatch[2]!.trim();
      const normalizedList = DYNAMIC_PREFIX_RE.test(listExpr)
        ? registerDynamic(listExpr)
        : replaceInlineDynamicTokens(listExpr, registerDynamic);
      return `{% for ${forMatch[1]!} in ${normalizedList} %}`;
    }
  }
  return `{% ${trimmed} %}`;
}

function findMatchingDelimiter(template: string, startIdx: number, closeSeq: "}}" | "%}"): number {
  for (let i = startIdx; i < template.length - 1; i++) {
    const ch = template[i]!;
    if (ch === '"' || ch === "'") {
      i = findQuoteEnd(template, i);
      continue;
    }
    if (ch === closeSeq[0] && template[i + 1] === closeSeq[1]) return i;
  }
  return -1;
}

/** Rewrites Inkade template shorthands (AI prompts, colon filters, `!` negation, dynamic lookups) to standard LiquidJS. */
export function prepareLiquidTemplate(
  template: string,
  ctx?: DynamicLookupContext,
): PreparedLiquidTemplate {
  const dynamicScope: Record<string, unknown> = {};
  const dynamicByExpr = new Map<string, string>();
  let dynCounter = 0;
  const registerDynamic = (rawExpr: string): string => {
    const key = rawExpr.trim();
    const existing = dynamicByExpr.get(key);
    if (existing) return existing;
    const varName = `__inkade_dyn_${dynCounter++}`;
    dynamicByExpr.set(key, varName);
    dynamicScope[varName] = resolveDynamicLookup(key, ctx);
    return varName;
  };

  const branchStack: Array<"if" | "unless"> = [];
  let out = "";
  let i = 0;
  while (i < template.length) {
    if (template.startsWith("{{", i)) {
      const endIdx = findMatchingDelimiter(template, i + 2, "}}");
      if (endIdx !== -1) {
        out += normalizeOutputInner(template.slice(i + 2, endIdx), registerDynamic);
        i = endIdx + 2;
        continue;
      }
    }
    if (template.startsWith("{%", i)) {
      const endIdx = findMatchingDelimiter(template, i + 2, "%}");
      if (endIdx !== -1) {
        out += normalizeTagInner(template.slice(i + 2, endIdx), branchStack, registerDynamic);
        i = endIdx + 2;
        continue;
      }
    }
    out += template[i]!;
    i++;
  }
  return { source: out, dynamicScope };
}
