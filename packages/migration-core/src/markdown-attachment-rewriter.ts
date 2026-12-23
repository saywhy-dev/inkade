import { mapMarkdownOutsideCode, rewriteSyncAttachmentTokens } from "@inkade/core/pure";

const INKADE_DEEP_LINK_RE = /(inkade:\/\/[a-z][a-z0-9_-]*\/)([A-Za-z0-9_-]+)/gi;
const INKADE_ATTACHMENT_URI_RE = /(inkade-attachment:\/\/)(att_[A-Za-z0-9_-]+)/gi;
const WIKILINK_RE = /\[\[([^\]|#\n]+)(#[^\]|\n]*)?(\|[^\]\n]*)?\]\]/g;
const BLOCK_REF_RE = /\(\(([A-Za-z0-9_-]+)\)\)/g;
const ATTACHMENT_SCAN_RE = /(?:\/api\/v1\/attachments\/|inkade-attachment:\/\/|(?<![A-Za-z0-9_-])attachment:)(att_[A-Za-z0-9_-]+)/g;
const EMBED_FENCE_LANGS = new Set(["inkade-task", "inkade_task", "inkade-artifact", "inkade_artifact"]);
const FENCE_OPEN_RE = /^((?: {0,3}> ?)*)([ \t]*)(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^((?: {0,3}> ?)*)[ \t]*(`{3,}|~{3,})[ \t]*$/;
const FENCE_ID_LINE_RE = /^([ \t]*(?:id|taskId)[ \t]*:[ \t]*["']?)([A-Za-z0-9_-]+)(["']?[ \t]*)$/;

export interface RewriteMarkdownReferencesOptions {
  /** Rewrites `id:` / `taskId:` lines strictly inside top-level `inkade-task` / `inkade-artifact` fences. Defaults to `false`. */
  readonly rewriteInkadeFences?: boolean | undefined;
}

function rewriteNonCode(chunk: string, idMap: ReadonlyMap<string, string>): string {
  let out = rewriteSyncAttachmentTokens(chunk, idMap);
  if (out.includes("inkade-attachment://")) {
    out = out.replace(INKADE_ATTACHMENT_URI_RE, (full, prefix: string, id: string) => {
      const mapped = idMap.get(id);
      return mapped && mapped !== id ? `${prefix}${mapped}` : full;
    });
  }
  if (out.includes("inkade://")) {
    out = out.replace(INKADE_DEEP_LINK_RE, (full, prefix: string, id: string) => {
      const mapped = idMap.get(id);
      return mapped && mapped !== id ? `${prefix}${mapped}` : full;
    });
  }
  if (out.includes("[[")) {
    out = out.replace(WIKILINK_RE, (full, target: string, heading: string | undefined, alias: string | undefined) => {
      const trimmed = target.trim();
      const mapped = idMap.get(trimmed);
      if (!mapped || mapped === trimmed) return full;
      const h = heading === undefined ? "" : heading;
      const a = alias === undefined ? "" : alias;
      return `[[${target.replace(trimmed, mapped)}${h}${a}]]`;
    });
  }
  if (out.includes("((")) {
    out = out.replace(BLOCK_REF_RE, (full, id: string) => {
      const mapped = idMap.get(id);
      return mapped && mapped !== id ? `((${mapped}))` : full;
    });
  }
  return out;
}

function rewriteTopLevelEmbedFences(markdown: string, idMap: ReadonlyMap<string, string>): string {
  if (!markdown.includes("inkade")) return markdown;
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let inEmbed = false;
  return markdown.split("\n").map((rawLine) => {
    const hasCr = rawLine.endsWith("\r");
    const line = hasCr ? rawLine.slice(0, -1) : rawLine;
    if (fenceChar !== null) {
      const close = FENCE_CLOSE_RE.exec(line);
      if (close?.[2] && close[2][0] === fenceChar && close[2].length >= fenceLen) {
        fenceChar = null; fenceLen = 0; inEmbed = false;
        return rawLine;
      }
      if (!inEmbed) return rawLine;
      const next = line.replace(FENCE_ID_LINE_RE, (full, p: string, id: string, trail: string) => {
        const mapped = idMap.get(id);
        return mapped && mapped !== id ? `${p}${mapped}${trail}` : full;
      });
      return hasCr ? `${next}\r` : next;
    }
    const open = FENCE_OPEN_RE.exec(line);
    if (open?.[3]) {
      const marker = open[3];
      const ch = marker[0] as "`" | "~";
      const info = open[4] === undefined ? "" : open[4].trim();
      if (!(ch === "`" && info.includes("`"))) {
        fenceChar = ch; fenceLen = marker.length;
        const lang = info.split(/\s+/)[0];
        inEmbed = lang !== undefined && EMBED_FENCE_LANGS.has(lang.toLowerCase());
      }
    }
    return rawLine;
  }).join("\n");
}

/** Rewrites attachment refs, `inkade://` links, wikilinks, and block refs strictly outside fenced/inline code. */
export function rewriteMarkdownAttachmentsAndLinks(markdown: string, idMap: ReadonlyMap<string, string>, options?: RewriteMarkdownReferencesOptions): string {
  if (!markdown || idMap.size === 0) return markdown;
  const rewritten = mapMarkdownOutsideCode(markdown, (chunk) => rewriteNonCode(chunk, idMap));
  return options?.rewriteInkadeFences ? rewriteTopLevelEmbedFences(rewritten, idMap) : rewritten;
}

/** Extracts deduplicated `att_...` IDs referenced outside fenced code blocks and inline code spans. */
export function extractMarkdownAttachmentRefs(markdown: string, validAttachmentIds?: ReadonlySet<string>): string[] {
  if (!markdown || !markdown.includes("att_")) return [];
  const found = new Set<string>();
  mapMarkdownOutsideCode(markdown, (chunk) => {
    if (!chunk.includes("att_")) return chunk;
    ATTACHMENT_SCAN_RE.lastIndex = 0;
    let m = ATTACHMENT_SCAN_RE.exec(chunk);
    while (m !== null) {
      const attId = m[1];
      if (attId && (!validAttachmentIds || validAttachmentIds.has(attId))) found.add(attId);
      m = ATTACHMENT_SCAN_RE.exec(chunk);
    }
    return chunk;
  });
  return [...found];
}
