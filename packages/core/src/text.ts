export const CJK_CHAR_REGEX =
  /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const CJK_CHAR_GLOBAL_REGEX =
  /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;

const WORDS_PER_MINUTE = 260;

export interface ReadingStats {
  readonly words: number;
  readonly cjkChars: number;
  readonly latinWords: number;
  readonly readingMinutes: number;
}

/**
 * Normalizes `\r\n` and lone `\r` line endings to canonical `\n`.
 */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/**
 * Truncates `text` to at most `maxLength` code units, trimming trailing whitespace before `ellipsis`.
 */
export function truncateText(text: string, maxLength: number, ellipsis = "…"): string {
  const safeMax = Number.isFinite(maxLength) ? Math.max(0, Math.floor(maxLength)) : 0;
  if (safeMax === 0) return "";
  if (text.length <= safeMax) return text;
  if (safeMax <= ellipsis.length) {
    return text.slice(0, safeMax);
  }
  const sliceLen = safeMax - ellipsis.length;
  const head = text.slice(0, sliceLen).trimEnd();
  return `${head || text.slice(0, sliceLen)}${ellipsis}`;
}

/**
 * Returns true if `text` contains at least one CJK, Kana, or Hangul character.
 */
export function containsCjk(text: string): boolean {
  return CJK_CHAR_REGEX.test(text);
}

/**
 * Computes CJK-aware word counts and estimated reading minutes from Markdown source
 * using zero heavy AST dependencies.
 */
export function computeReadingStats(markdown: string): ReadingStats {
  const safeMarkdown = typeof markdown === "string" ? markdown : "";
  const plain = safeMarkdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/[#>*_\-[\]()!|]/g, " ")
    .trim();

  if (!plain) {
    return {
      words: 0,
      cjkChars: 0,
      latinWords: 0,
      readingMinutes: 0,
    };
  }

  const cjkChars = (plain.match(CJK_CHAR_GLOBAL_REGEX) ?? []).length;
  const nonCjk = plain.replace(CJK_CHAR_GLOBAL_REGEX, " ").trim();
  const latinWords = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
  const words = cjkChars + latinWords;

  return {
    words,
    cjkChars,
    latinWords,
    readingMinutes: words === 0 ? 0 : Math.max(1, Math.ceil(words / WORDS_PER_MINUTE)),
  };
}

/**
 * Lightweight, dependency-free Markdown-to-excerpt stripper for list cards and previews.
 * For full AST-accurate indexing/TOC extraction, use `extractExcerpt` / `parseDocumentOnce`.
 */
export function stripMarkdownToExcerpt(markdown: string, maxLength = 200): string {
  const safe = typeof markdown === "string" ? markdown : "";
  if (!safe.trim()) return "";

  const cleaned = normalizeLineEndings(safe)
    .replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/`?inkade:\/\/[^\s)\]`"'<>]+`?/gi, "")
    .replace(/\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gi, "")
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*?)?\/?>/g, " ")
    .replace(/^[ \t]*(?:#{1,6}\s+|>(?!=)\s*|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)/gm, "")
    .replace(/[*_~`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

  return truncateText(cleaned, maxLength);
}

/**
 * Strips trailing 32-hex Notion export UUID suffixes from file or folder names
 * (e.g. `"Project Roadmap 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d"` -> `"Project Roadmap"`).
 */
export function stripNotionUuidSuffix(rawName: string): string {
  const withoutExt = rawName.replace(/\.(md|markdown|csv|html?)$/i, "");
  const stripped = withoutExt.replace(/[\s_-]+[0-9a-f]{32}$/i, "").trim();
  return stripped || withoutExt.trim() || "Untitled";
}
