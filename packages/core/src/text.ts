export const CJK_CHAR_REGEX =
  /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;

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

function isCjkCodeUnit(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af)
  );
}

function isJsWhitespaceCodeUnit(code: number): boolean {
  if (code <= 0x20) {
    return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  }
  if (code < 0x00a0) return false;
  return (
    code === 0x00a0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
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

  let cjkChars = 0;
  let latinWords = 0;
  let inLatinWord = false;
  for (let i = 0; i < plain.length; i += 1) {
    const code = plain.charCodeAt(i);
    if (isCjkCodeUnit(code)) {
      cjkChars += 1;
      inLatinWord = false;
    } else if (isJsWhitespaceCodeUnit(code)) {
      inLatinWord = false;
    } else if (!inLatinWord) {
      latinWords += 1;
      inLatinWord = true;
    }
  }
  const words = cjkChars + latinWords;

  return {
    words,
    cjkChars,
    latinWords,
    readingMinutes: words === 0 ? 0 : Math.max(1, Math.ceil(words / WORDS_PER_MINUTE)),
  };
}

const FRONTMATTER_REGEX = /^---\n[\s\S]*?\n---(?:\n|$)/;
const FENCE_OPEN_REGEX = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
const DROPPED_PLAIN_TEXT_FENCE_LANGS = new Set(["inkade-view", "inkade-pending"]);

function stripMarkdownProseSegment(segment: string): string {
  return segment
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/`?inkade:\/\/[^\s)\]`"'<>]+`?/gi, "")
    .replace(/\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gi, "")
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*?)?\/?>/g, " ")
    .replace(/^[ \t]*(?:#{1,6}\s+|>(?!=)\s*|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)/gm, "")
    .replace(/[*_~`]+/g, "");
}

/**
 * Lightweight, dependency-free Markdown-to-excerpt stripper for list cards and previews.
 * For full AST-accurate indexing/TOC extraction, use `extractExcerpt` / `parseDocumentOnce`.
 */
export function stripMarkdownToExcerpt(markdown: string, maxLength = 200): string {
  const safe = typeof markdown === "string" ? markdown : "";
  if (!safe.trim()) return "";

  const withoutFences = normalizeLineEndings(safe)
    .replace(FRONTMATTER_REGEX, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ");

  const cleaned = stripMarkdownProseSegment(withoutFences).replace(/\s+/g, " ").trim();
  return truncateText(cleaned, maxLength);
}

/**
 * Lightweight, dependency-free Markdown-to-plain-text normalizer for local FTS indexing.
 * Drops YAML frontmatter and `inkade-view`/`inkade-pending` fences while preserving ordinary
 * fenced code block bodies so code keywords remain searchable.
 */
export function stripMarkdownToPlainText(markdown: string): string {
  const safe = typeof markdown === "string" ? markdown : "";
  if (!safe.trim()) return "";

  const lines = normalizeLineEndings(safe).replace(FRONTMATTER_REGEX, "").split("\n");
  const segments: string[] = [];
  let proseLines: string[] = [];
  let codeLines: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let dropFence = false;

  const flushProse = (): void => {
    if (proseLines.length === 0) return;
    segments.push(stripMarkdownProseSegment(proseLines.join("\n")));
    proseLines = [];
  };

  for (const line of lines) {
    if (fenceChar !== null) {
      const trimmedStart = line.trimStart();
      let run = 0;
      while (trimmedStart[run] === fenceChar) run += 1;
      const isClosingFence = run >= fenceLen && trimmedStart.slice(run).trim().length === 0;
      if (isClosingFence) {
        if (!dropFence && codeLines.length > 0) {
          segments.push(codeLines.join("\n"));
        }
        codeLines = [];
        fenceChar = null;
        fenceLen = 0;
        dropFence = false;
      } else if (!dropFence) {
        codeLines.push(line);
      }
      continue;
    }

    const openMatch = FENCE_OPEN_REGEX.exec(line);
    if (openMatch?.[1]) {
      const marker = openMatch[1];
      const rawInfo = openMatch[2];
      const info = typeof rawInfo === "string" ? rawInfo.trim() : "";
      if (!(marker[0] === "`" && info.includes("`"))) {
        const spaceIdx = info.search(/\s/);
        const lang = (spaceIdx === -1 ? info : info.slice(0, spaceIdx)).toLowerCase();
        flushProse();
        fenceChar = marker[0] === "~" ? "~" : "`";
        fenceLen = marker.length;
        dropFence = DROPPED_PLAIN_TEXT_FENCE_LANGS.has(lang);
        codeLines = [];
        continue;
      }
    }

    proseLines.push(line);
  }

  flushProse();
  if (fenceChar !== null && !dropFence && codeLines.length > 0) {
    segments.push(codeLines.join("\n"));
  }

  return segments.join(" ").replace(/\s+/g, " ").trim();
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
