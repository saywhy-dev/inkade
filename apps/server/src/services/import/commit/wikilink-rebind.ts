import { basename } from "node:path";
import {
  rewriteObsidianWikiLinks,
  type ParsedObsidianWikiLink,
} from "../../../lib/wikilink-ast.ts";
import type { DocumentId } from "@inkade/core";
import type { AttachmentDownload, ImportedDocument, ParsedImportDocCandidate } from "../types.ts";
import type { ImportCommitContext } from "./context.ts";

/**
 * Pass 2 of the commit: rewrites links inside the freshly written documents now that every title
 * and attachment target exists — Obsidian `[[WikiLink]]`/`![[embed]]` and Notion's relative
 * `[Text](Page.md)` links — without creating a revision (imports stay one revision per document).
 */
export async function rebindImportedLinks(
  ctx: ImportCommitContext,
  importedDocMap: ReadonlyMap<DocumentId, ImportedDocument>,
): Promise<number> {
  let wikilinksReboundCount = 0;

  for (const { doc, candidate } of importedDocMap.values()) {
    let nextMarkdown = doc.contentMarkdown;
    let docRebound = 0;

    if (ctx.format === "obsidian" && nextMarkdown.includes("[[")) {
      const rewritten = rewriteObsidianWikiLinks(nextMarkdown, (link) =>
        resolveObsidianLink(ctx, link),
      );
      nextMarkdown = rewritten.markdown;
      docRebound += rewritten.rewrittenCount;
    }

    if (ctx.format === "notion") {
      const notion = rewriteNotionLinks(nextMarkdown, candidate, ctx.titleByLookupKey);
      nextMarkdown = notion.markdown;
      docRebound += notion.reboundCount;
    }

    if (nextMarkdown !== doc.contentMarkdown) {
      await ctx.deps.documentRepo.updateDocument(
        ctx.principal.workspaceId,
        doc.id,
        { contentMarkdown: nextMarkdown, unreadAgentUpdate: doc.unreadAgentUpdate },
        { actorType: ctx.principal.actorType, actorId: ctx.principal.actorId, skipRevision: true },
      );
      wikilinksReboundCount += docRebound;
    }

    ctx.deps.onDocumentChanged?.(ctx.principal.workspaceId, doc.id);
  }

  return wikilinksReboundCount;
}

/** Embed → uploaded attachment URL; plain link → the imported document's real title. */
function resolveObsidianLink(
  ctx: ImportCommitContext,
  link: ParsedObsidianWikiLink,
): string | null {
  if (link.isEmbed) {
    const att = lookupAttachment(ctx.attachmentDownloadByKey, link.target);
    return att ? `![${att.filename}](${att.url})` : null;
  }
  const rawTarget = link.target;
  const noExt = rawTarget.replace(/\.(md|markdown)$/i, "");
  const resolvedTitle =
    ctx.titleByLookupKey.get(rawTarget.toLowerCase()) ??
    ctx.titleByLookupKey.get(noExt.toLowerCase()) ??
    ctx.titleByLookupKey.get(basename(noExt).toLowerCase());
  if (!resolvedTitle) return null;
  const anchorPart = link.anchor ? `#${link.anchor}` : "";
  const aliasPart = link.alias ? `|${link.alias}` : "";
  return `[[${resolvedTitle}${anchorPart}${aliasPart}]]`;
}

function lookupAttachment(
  attachmentDownloadByKey: ReadonlyMap<string, AttachmentDownload>,
  target: string,
): AttachmentDownload | null {
  return (
    attachmentDownloadByKey.get(target.toLowerCase()) ??
    attachmentDownloadByKey.get(basename(target).toLowerCase()) ??
    null
  );
}

/** Turns Notion `[Text](Page%20<uuid>.md)` links into `[[Title]]` when the target was imported. */
function rewriteNotionLinks(
  markdown: string,
  candidate: ParsedImportDocCandidate,
  titleByLookupKey: ReadonlyMap<string, string>,
): { readonly markdown: string; readonly reboundCount: number } {
  let next = markdown;
  let reboundCount = 0;
  for (const target of candidate.notionLinkTargets ?? []) {
    const resolvedTitle =
      titleByLookupKey.get(target.strippedTitle.toLowerCase()) ?? target.strippedTitle;
    const escaped = target.rawHref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\[([^\\]]*)\\]\\(${escaped}\\)`, "g");
    const replaced = next.replace(re, `[[${resolvedTitle}]]`);
    if (replaced !== next) {
      next = replaced;
      reboundCount += 1;
    }
  }
  return { markdown: next, reboundCount };
}
