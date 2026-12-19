import { Liquid } from "liquidjs";
import { formatMarkdownBlockquote } from "../dom-utils.ts";
import { htmlToInkadeMarkdown } from "../markdown.ts";
import { createLiquidSandboxOptions } from "./liquid-sandbox.ts";
import { sanitizeWikilinkScalar } from "./sanitize.ts";

export function stringifyTemplateValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => stringifyTemplateValue(item)).join(", ");
  }
  if (typeof value === "object") {
    try {
      return JSON.stringify(value) ?? "";
    } catch {
      // intentional-fallback: best-effort parse failed; empty string is a safe fallback
      return "";
    }
  }
  return "";
}

function asArray(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value as unknown[];
  const s = stringifyTemplateValue(value);
  if (!s.trim()) return [];
  if (s.includes("\n")) {
    return s.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  }
  return s.split(",").map((part) => part.trim()).filter(Boolean);
}

function formatDateToken(raw: unknown, fmtArg?: unknown): string {
  const s = stringifyTemplateValue(raw).trim();
  if (!s) return "";
  const parsed = s.toLowerCase() === "now" ? new Date() : new Date(s);
  if (Number.isNaN(parsed.getTime())) return s;

  const fmt = fmtArg !== undefined ? stringifyTemplateValue(fmtArg).trim() || "YYYY-MM-DD" : "YYYY-MM-DD";
  if (fmt.toUpperCase() === "ISO") return parsed.toISOString();

  const yyyy = String(parsed.getFullYear());
  const mm = String(parsed.getMonth() + 1).padStart(2, "0");
  const dd = String(parsed.getDate()).padStart(2, "0");
  const hh = String(parsed.getHours()).padStart(2, "0");
  const min = String(parsed.getMinutes()).padStart(2, "0");
  const ss = String(parsed.getSeconds()).padStart(2, "0");

  return fmt
    .replace(/YYYY/g, yyyy)
    .replace(/MM/g, mm)
    .replace(/DD/g, dd)
    .replace(/HH/g, hh)
    .replace(/mm/g, min)
    .replace(/ss/g, ss);
}

type LiquidFilterImpl = (...args: unknown[]) => unknown;

/**
 * Characters that make an Obsidian wikilink target invalid or mis-targeting:
 * `[[ ]]` delimiters, `|` alias separator, `#` heading anchor, `^` block reference,
 * raw angle brackets, and line breaks.
 */
const WIKILINK_UNSAFE_TARGET_RE = /[[\]|#^>\r\n]/;

export const INKADE_LIQUID_FILTERS: Readonly<Record<string, LiquidFilterImpl>> = {
  trim: (val) => stringifyTemplateValue(val).trim(),
  lower: (val) => stringifyTemplateValue(val).toLowerCase(),
  upper: (val) => stringifyTemplateValue(val).toUpperCase(),
  capitalize: (val) => {
    const s = stringifyTemplateValue(val);
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
  },
  title: (val) =>
    stringifyTemplateValue(val).replace(/\b\w/g, (ch) => ch.toUpperCase()),
  replace: (val, search, replacement) => {
    const s = stringifyTemplateValue(val);
    const needle = stringifyTemplateValue(search);
    const next = stringifyTemplateValue(replacement);
    if (!needle) return s;
    return s.split(needle).join(next);
  },
  slice: (val, startArg, endArg) => {
    const start = Number.parseInt(stringifyTemplateValue(startArg) || "0", 10) || 0;
    const end =
      endArg !== undefined && endArg !== null
        ? Number.parseInt(stringifyTemplateValue(endArg), 10)
        : undefined;
    if (Array.isArray(val)) return (val as unknown[]).slice(start, end);
    return stringifyTemplateValue(val).slice(start, end);
  },
  truncate: (val, lenArg) => {
    const maxLen = Math.max(1, Number.parseInt(stringifyTemplateValue(lenArg) || "140", 10) || 140);
    const s = stringifyTemplateValue(val).trim();
    return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
  },
  strip_tags: (val) =>
    stringifyTemplateValue(val)
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  markdown: (val) => htmlToInkadeMarkdown(stringifyTemplateValue(val)),
  blockquote: (val) => formatMarkdownBlockquote(stringifyTemplateValue(val)),
  callout: (val, kindArg) => {
    const kind = (stringifyTemplateValue(kindArg) || "NOTE").trim().toUpperCase() || "NOTE";
    const quoted = formatMarkdownBlockquote(stringifyTemplateValue(val));
    return quoted ? `> [!${kind}]\n${quoted}` : "";
  },
  wikilink: (val) => {
    const raw = stringifyTemplateValue(val).trim();
    if (!raw) return "";
    const inner = raw.startsWith("[[") && raw.endsWith("]]") ? raw.slice(2, -2) : raw;
    const safe = sanitizeWikilinkScalar(inner);
    if (!safe) return "";
    // Degrade to plain text when the target can never be a valid wikilink, instead of
    // emitting a dangling or mis-targeting link into an external Markdown host.
    return WIKILINK_UNSAFE_TARGET_RE.test(safe) ? safe : `[[${safe}]]`;
  },
  slug: (val) =>
    stringifyTemplateValue(val)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
      .replace(/^-+|-+$/g, ""),
  encode_uri: (val) => encodeURIComponent(stringifyTemplateValue(val)),
  split: (val, sepArg) => {
    const sep = sepArg !== undefined ? stringifyTemplateValue(sepArg) : ",";
    return stringifyTemplateValue(val)
      .split(sep)
      .map((x) => x.trim())
      .filter(Boolean);
  },
  join: (val, sepArg) => {
    const sep = sepArg !== undefined ? stringifyTemplateValue(sepArg) : ", ";
    return asArray(val).map((x) => stringifyTemplateValue(x)).join(sep);
  },
  first: (val) => asArray(val)[0] ?? "",
  last: (val) => {
    const arr = asArray(val);
    return arr[arr.length - 1] ?? "";
  },
  length: (val) => (Array.isArray(val) ? val.length : stringifyTemplateValue(val).length),
  unique: (val) => [...new Set(asArray(val).map((x) => stringifyTemplateValue(x)))],
  map: (val, tplArg) => {
    const tpl = tplArg !== undefined ? stringifyTemplateValue(tplArg) : "{{item}}";
    return asArray(val).map((item) => tpl.replace(/\{\{\s*item\s*\}\}/g, stringifyTemplateValue(item)));
  },
  default: (val, fallbackArg) => {
    const fallback = fallbackArg !== undefined ? fallbackArg : "";
    if (val === null || val === undefined) return fallback;
    if (Array.isArray(val)) return val.length > 0 ? val : fallback;
    return stringifyTemplateValue(val).trim() ? val : fallback;
  },
  json: (val) => JSON.stringify(val ?? null, null, 2),
  date: (val, fmtArg) => formatDateToken(val, fmtArg),
};

export function registerInkadeLiquidFilters(engine: Liquid): void {
  for (const [name, impl] of Object.entries(INKADE_LIQUID_FILTERS)) {
    engine.registerFilter(name, impl);
  }
}

/**
 * Normalizes colon-delimited filter arguments (`replace:"a":"b"`, `slice:0:5`)
 * into standard Liquid comma-delimited syntax (`replace:"a", "b"`, `slice:0, 5`)
 * while preserving colons inside string literals.
 */
export function normalizeFilterSegmentForLiquid(segment: string): string {
  const trimmed = segment.trim();
  if (!trimmed) return "";

  let firstColon = -1;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < trimmed.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ":") {
      firstColon = i;
      break;
    }
  }

  if (firstColon === -1) return trimmed;
  const name = trimmed.slice(0, firstColon).trim();
  const rest = trimmed.slice(firstColon + 1).trim();
  let normalizedArgs = "";
  quote = null;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < rest.length) {
        normalizedArgs += ch + rest[i + 1]!;
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      normalizedArgs += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      normalizedArgs += ch;
      continue;
    }
    if (ch === ":") {
      normalizedArgs += ", ";
      continue;
    }
    normalizedArgs += ch;
  }

  return `${name}: ${normalizedArgs}`;
}

let sharedFilterLiquidEngine: Liquid | null = null;

function getSharedFilterLiquidEngine(): Liquid {
  if (!sharedFilterLiquidEngine) {
    sharedFilterLiquidEngine = new Liquid(
      createLiquidSandboxOptions({
        outputEscape: stringifyTemplateValue,
      }),
    );
    registerInkadeLiquidFilters(sharedFilterLiquidEngine);
  }
  return sharedFilterLiquidEngine;
}

/**
 * Evaluates a list of Inkade Liquid filter expressions against `initialValue` via LiquidJS.
 */
export function applyFilterPipeline(initialValue: unknown, filterExprs: readonly string[]): string {
  const normalized = filterExprs
    .map((expr) => normalizeFilterSegmentForLiquid(expr))
    .filter(Boolean);
  if (normalized.length === 0) {
    return stringifyTemplateValue(initialValue);
  }
  const rendered: unknown = getSharedFilterLiquidEngine().parseAndRenderSync(
    `{{ __input | ${normalized.join(" | ")} }}`,
    { __input: initialValue },
  );
  return stringifyTemplateValue(rendered);
}
