import { basename } from "node:path";
import {
  IMPORT_FORMATS,
  parseDocumentOnceCached,
  type DocumentId,
  type ParsedMarkdownDocument,
  EXECUTION_MODES,
} from "@inkade/core";
import { DEFAULT_BULK_CHUNK_SIZE } from "../../../application/command-pipeline.ts";
import { defineCommand } from "../../../application/command-contract.ts";
import {
  rewriteObsidianWikiLinks,
  type ParsedObsidianWikiLink,
} from "../../../lib/wikilink-ast.ts";
import type { AttachmentDownload, ImportedDocument, ParsedImportDocCandidate } from "../types.ts";
import type { ImportCommitContext } from "./context.ts";

/** One imported document to rewrite, carrying the candidate its links were parsed from. */
export interface ImportLinkRebindInput {
  readonly doc: ImportedDocument["doc"];
  readonly candidate: ParsedImportDocCandidate;
}

interface ImportLinkRebindPlan {
  readonly markdown: string;
  readonly reboundCount: number;
  /** Present only when the body changes: the store then never re-parses under the write lock. */
  readonly parsedDocument?: ParsedMarkdownDocument | undefined;
}

interface ImportLinkRebindOutcome {
  readonly reboundCount: number;
}

/**
 * Pass 2 of the commit: rewrites links inside the freshly written documents now that every title
 * and attachment target exists — Obsidian `[[WikiLink]]`/`![[embed]]` and Notion's relative
 * `[Text](Page.md)` links — and records a matching revision so 3-Way Merge sees an exact ancestor.
 * The rebinds queue into the import's shared post-commit queue, so the coalesced `import.committed`
 * poke is published only after both passes are durable.
 */
function importLinkRebindCommand(ctx: ImportCommitContext) {
  return defineCommand<ImportLinkRebindInput, ImportLinkRebindPlan, ImportLinkRebindOutcome>({
    kind: "import.document.rebind",
    // Content rewrites record their revision through the import batch ledger only; adding one
    // generic audit row per document would double the batch's mutation count.
    mutating: false,
    mutatesSync: (_input, _plan, outcome) => outcome.reboundCount > 0,
    pokeReason: "import.committed",
    prepare: ({ input }) => planLinkRebind(ctx, input),
    commit: async ({ kernel, principal, input, prepared, postCommit }) => {
      if (prepared.parsedDocument !== undefined) {
        await kernel.proseTree.updateDocument(
          principal.workspaceId,
          input.doc.id,
          {
            contentMarkdown: prepared.markdown,
            unreadAgentUpdate: input.doc.unreadAgentUpdate,
            changeSummary: "Rebound imported links",
          },
          {
            actorType: principal.actorType,
            actorId: principal.actorId,
            batchId: ctx.batchId,
            executionMode: EXECUTION_MODES.byKey.Autonomous,
            parsedDocument: prepared.parsedDocument,
          },
        );
      }
      postCommit.enqueueDocumentIndex(principal.workspaceId, input.doc.id);
      return { reboundCount: prepared.parsedDocument === undefined ? 0 : prepared.reboundCount };
    },
  });
}

/**
 * Reads the document body and resolves every resolvable link target. Pure: no writes, no revision
 * rows, so the whole pass can run outside the SQLite write lock.
 */
function planLinkRebind(ctx: ImportCommitContext, input: ImportLinkRebindInput): ImportLinkRebindPlan {
  let nextMarkdown = input.doc.contentMarkdown;
  let reboundCount = 0;

  if (ctx.format === IMPORT_FORMATS.byKey.Obsidian && nextMarkdown.includes("[[")) {
    const rewritten = rewriteObsidianWikiLinks(nextMarkdown, (link) => resolveObsidianLink(ctx, link));
    nextMarkdown = rewritten.markdown;
    reboundCount += rewritten.rewrittenCount;
  }

  if (ctx.format === IMPORT_FORMATS.byKey.Notion) {
    const notion = rewriteNotionLinks(nextMarkdown, input.candidate, ctx.titleByLookupKey);
    nextMarkdown = notion.markdown;
    reboundCount += notion.reboundCount;
  }

  return nextMarkdown === input.doc.contentMarkdown
    ? { markdown: nextMarkdown, reboundCount }
    : {
        markdown: nextMarkdown,
        reboundCount,
        parsedDocument: parseDocumentOnceCached(nextMarkdown),
      };
}

/** Runs pass 2 over every document pass 1 wrote and sums the rewritten links. */
export async function rebindImportedLinks(
  ctx: ImportCommitContext,
  importedDocMap: ReadonlyMap<DocumentId, ImportedDocument>,
): Promise<number> {
  const inputs: ImportLinkRebindInput[] = [...importedDocMap.values()].map(
    ({ doc, candidate }) => ({ doc, candidate }),
  );
  const planned = await ctx.commandPipeline.runBulkChunked(
    importLinkRebindCommand(ctx),
    ctx.principal,
    inputs,
    ctx.execCtx,
    { chunkSize: DEFAULT_BULK_CHUNK_SIZE },
  );
  return planned.reduce((total, outcome) => total + outcome.reboundCount, 0);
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
