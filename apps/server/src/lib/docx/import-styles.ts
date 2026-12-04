import {
  findFirstChild,
  findFirstDescendant,
  getElementChildren,
  getXmlAttr,
  getXmlElementText,
  parseOrderedXmlRoot,
  type XmlElementView,
} from "./xml-utils.ts";

export interface DocxRelTarget {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly targetMode?: string | undefined;
}

export interface DocxStyleInfo {
  readonly headingLevel?: number | undefined;
  readonly isTitle: boolean;
  readonly isCode: boolean;
  readonly codeLang?: string | undefined;
  readonly isQuote: boolean;
}

export interface DocxRunFormatting {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly strike: boolean;
  readonly code: boolean;
}

export type InlineToken =
  | { readonly kind: "run"; readonly text: string; readonly fmt: DocxRunFormatting }
  | { readonly kind: "raw"; readonly markdown: string };

export function parseDocxRelsXml(xmlBytes: Uint8Array | undefined): Map<string, DocxRelTarget> {
  const map = new Map<string, DocxRelTarget>();
  if (!xmlBytes) return map;
  const root = parseOrderedXmlRoot(xmlBytes);
  if (!root) return map;
  for (const rel of getElementChildren(root, "Relationship")) {
    const id = getXmlAttr(rel, "Id");
    const type = getXmlAttr(rel, "Type") ?? "";
    const target = getXmlAttr(rel, "Target") ?? "";
    const targetMode = getXmlAttr(rel, "TargetMode");
    if (!id || !target) continue;
    map.set(id, { id, type, target, targetMode });
  }
  return map;
}

export function matchHeadingLevelFromLabel(rawLabel: string): number | undefined {
  const m =
    /^(?:heading|h)\s*([1-6])$/i.exec(rawLabel.trim()) ??
    /^标题\s*([1-6])$/.exec(rawLabel.trim());
  if (!m?.[1]) return undefined;
  return Number.parseInt(m[1], 10);
}

/** Maps `word/styles.xml` style ids/names onto the block roles the importer renders. */
export function parseDocxStylesXml(
  xmlBytes: Uint8Array | undefined,
): Map<string, DocxStyleInfo> {
  const map = new Map<string, DocxStyleInfo>();
  if (!xmlBytes) return map;
  const root = parseOrderedXmlRoot(xmlBytes);
  if (!root) return map;

  for (const styleEl of getElementChildren(root, "style")) {
    const styleInfo = toStyleInfo(styleEl);
    if (!styleInfo) continue;
    map.set(styleInfo.styleId.toLowerCase(), styleInfo.info);
  }

  return map;
}

function toStyleInfo(
  styleEl: XmlElementView,
): { readonly styleId: string; readonly info: DocxStyleInfo } | null {
  const styleId = getXmlAttr(styleEl, "styleId")?.trim();
  if (!styleId) return null;
  const nameEl = findFirstChild(styleEl, "name");
  const styleName = (nameEl ? getXmlAttr(nameEl, "val") : undefined)?.trim() ?? "";

  const pPr = findFirstChild(styleEl, "pPr");
  const outlineEl = pPr ? findFirstChild(pPr, "outlineLvl") : null;
  const outlineVal = outlineEl ? getXmlAttr(outlineEl, "val") : undefined;
  const parsedOutline =
    outlineVal !== undefined && /^[0-5]$/.test(outlineVal.trim())
      ? Number.parseInt(outlineVal.trim(), 10) + 1
      : undefined;

  const headingLevel =
    matchHeadingLevelFromLabel(styleId) ?? matchHeadingLevelFromLabel(styleName) ?? parsedOutline;

  const codeLang =
    /^code\s*\(([^)]+)\)$/i.exec(styleName)?.[1]?.trim() ??
    /^InkadeCode_(.+)$/i.exec(styleId)?.[1]?.trim() ??
    undefined;
  const isTitle = /^(?:title|标题)$/i.test(styleId) || /^(?:title|标题)$/i.test(styleName);
  const isCode = Boolean(codeLang) || isCodeStyleLabel(styleId) || isCodeStyleLabel(styleName);
  const isQuote = isQuoteStyleLabel(styleId) || isQuoteStyleLabel(styleName);

  return {
    styleId,
    info: { headingLevel, isTitle, isCode, codeLang, isQuote },
  };
}

export function isCodeStyleLabel(label: string): boolean {
  return /^(?:code|sourcecode|codeblock|code\s*block|verbatim|macrotext|preformatted|代码块)$/i.test(
    label,
  );
}

export function isQuoteStyleLabel(label: string): boolean {
  return /^(?:quote|intense\s*quote|block\s*text|blockquote|引用)$/i.test(label);
}

/** Reads `abstractNum`/`num` pairs so list paragraphs know whether they are ordered. */
export function parseDocxNumberingXml(xmlBytes: Uint8Array | undefined): {
  readonly isOrdered: (numId: string, ilvl: string) => boolean;
} {
  const abstractFormats = new Map<string, Map<string, string>>();
  const numToAbstract = new Map<string, string>();
  const numOverrides = new Map<string, Map<string, string>>();

  if (xmlBytes) {
    const root = parseOrderedXmlRoot(xmlBytes);
    if (root) {
      collectAbstractFormats(root, abstractFormats);
      collectNumMappings(root, numToAbstract, numOverrides);
    }
  }

  return {
    isOrdered: (numId: string, ilvl: string) => {
      const overrideFmt = numOverrides.get(numId)?.get(ilvl);
      const absId = numToAbstract.get(numId);
      const absFmt = absId ? abstractFormats.get(absId)?.get(ilvl) : undefined;
      const fmt = (overrideFmt ?? absFmt ?? "bullet").toLowerCase();
      return fmt !== "bullet" && fmt !== "none";
    },
  };
}

function collectAbstractFormats(
  root: XmlElementView,
  abstractFormats: Map<string, Map<string, string>>,
): void {
  for (const abs of getElementChildren(root, "abstractNum")) {
    const absId = getXmlAttr(abs, "abstractNumId");
    if (!absId) continue;
    const lvls = new Map<string, string>();
    for (const lvl of getElementChildren(abs, "lvl")) {
      const ilvl = getXmlAttr(lvl, "ilvl") ?? "0";
      const numFmtEl = findFirstChild(lvl, "numFmt");
      const numFmt = numFmtEl ? getXmlAttr(numFmtEl, "val") : undefined;
      if (numFmt) lvls.set(ilvl, numFmt);
    }
    abstractFormats.set(absId, lvls);
  }
}

function collectNumMappings(
  root: XmlElementView,
  numToAbstract: Map<string, string>,
  numOverrides: Map<string, Map<string, string>>,
): void {
  for (const num of getElementChildren(root, "num")) {
    const numId = getXmlAttr(num, "numId");
    if (!numId) continue;
    const absRef = findFirstChild(num, "abstractNumId");
    const absId = absRef ? getXmlAttr(absRef, "val") : undefined;
    if (absId) numToAbstract.set(numId, absId);

    for (const ov of getElementChildren(num, "lvlOverride")) {
      const ilvl = getXmlAttr(ov, "ilvl") ?? "0";
      const lvl = findFirstChild(ov, "lvl");
      const numFmtEl = lvl ? findFirstChild(lvl, "numFmt") : null;
      const numFmt = numFmtEl ? getXmlAttr(numFmtEl, "val") : undefined;
      if (numFmt) {
        const byLvl = numOverrides.get(numId) ?? new Map<string, string>();
        byLvl.set(ilvl, numFmt);
        numOverrides.set(numId, byLvl);
      }
    }
  }
}

/** `docProps/core.xml` title — the weakest but most authoritative title fallback. */
export function parseCoreTitleXml(xmlBytes: Uint8Array | undefined): string {
  if (!xmlBytes) return "";
  const root = parseOrderedXmlRoot(xmlBytes);
  if (!root) return "";
  const titleEl = findFirstDescendant(root, "title");
  return titleEl ? getXmlElementText(titleEl).trim() : "";
}

/** Word writes `<w:b/>` for "on" and `<w:b w:val="0|false|off"/>` for "off". */
export function isBooleanPropOn(el: XmlElementView | null): boolean {
  if (!el) return false;
  const val = getXmlAttr(el, "val")?.trim().toLowerCase();
  return val !== "0" && val !== "false" && val !== "off";
}

/** Renders one run token as Markdown, keeping surrounding whitespace outside the emphasis markers. */
export function formatRunTextToken(text: string, fmt: DocxRunFormatting): string {
  if (!text) return "";
  if (fmt.code) {
    const maxTicks = Math.max(0, ...(text.match(/`+/g) ?? []).map((s) => s.length));
    const ticks = "`".repeat(maxTicks + 1);
    const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
    return `${ticks}${pad}${text}${pad}${ticks}`;
  }

  let prefix = "";
  let core = text;
  let suffix = "";
  if (fmt.bold || fmt.italic || fmt.strike) {
    const leadMatch = /^(\s+)/.exec(core);
    if (leadMatch?.[1]) {
      prefix = leadMatch[1];
      core = core.slice(prefix.length);
    }
    const trailMatch = /(\s+)$/.exec(core);
    if (trailMatch?.[1]) {
      suffix = trailMatch[1];
      core = core.slice(0, core.length - suffix.length);
    }
  }
  if (!core) return text;
  if (fmt.strike) core = `~~${core}~~`;
  if (fmt.italic) core = `*${core}*`;
  if (fmt.bold) core = `**${core}**`;
  return `${prefix}${core}${suffix}`;
}

/** Merges adjacent runs with identical formatting, then renders them as Markdown. */
export function mergeAndRenderInlineTokens(tokens: readonly InlineToken[]): string {
  const merged: InlineToken[] = [];
  for (const tok of tokens) {
    if (tok.kind === "raw") {
      merged.push(tok);
      continue;
    }
    const prev = merged.at(-1);
    if (
      prev &&
      prev.kind === "run" &&
      prev.fmt.bold === tok.fmt.bold &&
      prev.fmt.italic === tok.fmt.italic &&
      prev.fmt.strike === tok.fmt.strike &&
      prev.fmt.code === tok.fmt.code
    ) {
      merged[merged.length - 1] = {
        kind: "run",
        text: `${prev.text}${tok.text}`,
        fmt: prev.fmt,
      };
    } else {
      merged.push(tok);
    }
  }

  return merged
    .map((tok) => (tok.kind === "raw" ? tok.markdown : formatRunTextToken(tok.text, tok.fmt)))
    .join("");
}

/** Resolves a relationship target to an archive path inside the package, rejecting external URLs. */
export function resolveWordTargetPath(rawTarget: string): string | null {
  const clean = rawTarget.replace(/\\/g, "/").trim();
  if (!clean) return null;
  if (/^(?:https?:|mailto:|tel:|data:|javascript:)/i.test(clean)) return null;
  const parts = clean.startsWith("/") ? clean.slice(1).split("/") : ["word", ...clean.split("/")];
  const resolved: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (resolved.length === 0) return null;
      resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  return resolved.join("/");
}

/** Lower-cases and slash-normalizes an OOXML package index so lookups are case-insensitive. */
export function normalizeArchiveMap(
  input: ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>,
): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const entries: ReadonlyArray<readonly [string, Uint8Array]> =
    input instanceof Map ? [...input.entries()] : Object.entries(input);
  for (const [rawKey, bytes] of entries) {
    const norm = rawKey.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
    if (norm) out.set(norm, bytes);
  }
  return out;
}
