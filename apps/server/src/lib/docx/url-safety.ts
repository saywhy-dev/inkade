import { isSafeExportHref, isSafeExternalUrl } from "@inkade/core";

/**
 * DOCX hyperlink allowlist. The shared allowlist rejects `javascript:`, `vbscript:`, `data:`,
 * `file:` and whitespace/entity obfuscations; DOCX links additionally need an explicit scheme.
 */
export function isSafeDocxHyperlinkUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("#")) return false;
  if (isSafeExternalUrl(trimmed)) return true;
  return isSafeExportHref(trimmed) && /^(?:mailto|tel):/i.test(trimmed);
}

/** Escapes Markdown link text so a title cannot break out of `[...]`. */
export function escapeMarkdownLinkText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/[[\]]/g, "\\$&").replace(/\r?\n/g, " ");
}

/** Escapes a validated URL for a Markdown link destination `(...)`. */
export function escapeMarkdownLinkUrl(url: string): string {
  return url.replace(/\\/g, "\\\\").replace(/([()<>])/g, "\\$1");
}
