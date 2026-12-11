import { truncateText, type DocumentRecord } from "@inkade/core";

export function stripMarkdownSyntax(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[^\n]*\n[\s\S]*?```/g, " ")
    .replace(/```[\s\S]*$/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[ade:[^|\]]+\|([^\]]+)\]\]/g, "$1")
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/(?:^|\n)\s*>?\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gi, "\n")
    .replace(/\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gi, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>(?!=)\s?/gm, "")
    .replace(/^[\t ]*[-*+]\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/^[\t ]*\d+\.\s+/gm, "")
    .replace(/^[-*_]{3,}$/gm, " ")
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*?)?\/?>/g, " ")
    .replace(/\$\$([\s\S]*?)\$\$/g, " $1 ")
    .replace(/\$([^$\n]+)\$/g, "$1")
    .replace(/(\*\*|~~|==|\*)/g, "")
    .replace(/(?<![\p{L}\p{N}_])_+|_+(?![\p{L}\p{N}_])/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stripLeadingTitlePrefix(cleanText: string, rawTitle?: string): string {
  if (!rawTitle) return cleanText;
  const cleanTitle = stripMarkdownSyntax(rawTitle).trim();
  if (!cleanTitle) return cleanText;

  let remaining = cleanText.trim();
  const titleLower = cleanTitle.toLowerCase();
  for (let pass = 0; pass < 2; pass += 1) {
    if (!remaining.toLowerCase().startsWith(titleLower)) break;
    const afterTitle = remaining.slice(cleanTitle.length);
    if (afterTitle.length > 0 && !/^[\s:：\-—·|/.,;。!?！？]/.test(afterTitle)) {
      break;
    }
    remaining = afterTitle.replace(/^[\s:：\-—·|/.,;。!?！？]+/, "").trim();
  }
  return remaining;
}

export function getDocumentExcerpt(
  doc: Partial<Pick<DocumentRecord, "title" | "contentText" | "contentMarkdown">> &
    Pick<DocumentRecord, "excerpt">,
  maxLen = 160,
): string {
  const candidates = [doc.excerpt, doc.contentText, doc.contentMarkdown];
  let clean = "";
  let firstNonEmpty = "";
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    const stripped = stripMarkdownSyntax(candidate);
    if (!stripped) continue;
    if (!firstNonEmpty) firstNonEmpty = stripped;
    const deduped = stripLeadingTitlePrefix(stripped, doc.title);
    if (deduped) {
      clean = deduped;
      break;
    }
  }
  if (!clean) clean = firstNonEmpty;
  if (!clean) return "";
  if (maxLen === 1) return clean.length <= 1 ? clean : "…";
  return truncateText(clean, maxLen);
}
