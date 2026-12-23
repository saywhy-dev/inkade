import {
  createId,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  ID_PREFIXES,
  InkadeError,
  normalizeClipUrl,
  WORKSPACE_HEALTH_ISSUE_KINDS,
  type DocumentId,
  type DocumentSummary,
  type ParsedWorkspaceHealthApplyInput,
  type ParsedWorkspaceHealthScanInput,
  type SpaceId,
  type WorkspaceHealthApplyResult,
  type WorkspaceHealthFinding,
  type WorkspaceHealthFindingDoc,
  type WorkspaceHealthScanResult,
  EXECUTION_MODES,
  WORKSPACE_HEALTH_ACTIONS,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import {
  createExecutionContext, withSuppressedAudit, type ExecutionContext,
} from "../application/execution-context.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import type { DocumentService } from "./document-service.ts";
import { assertNonEmptyWritePrincipal } from "./scope-guard.ts";

const MIN_TOPIC_CLUSTER_SIZE = 5;
const MAX_SCAN_DOCS = 500;
const OUTGOING_LINKS_BATCH_SIZE = 16;
const ARCHIVED_MARKER = "<!-- inkade:health-archived -->";
const HEALTH_SYSTEM_TAGS = new Set(["archived", "merged-duplicate"]);

function normalizeTitle(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

function toFindingDoc(doc: DocumentSummary, detail?: string): WorkspaceHealthFindingDoc {
  return {
    id: doc.id,
    title: doc.title,
    spaceId: doc.spaceId,
    kind: doc.kind,
    updatedAt: doc.updatedAt,
    ...(doc.sourceUrl ? { sourceUrl: doc.sourceUrl } : {}),
    ...(detail ? { detail } : {}),
  };
}

function isTocLikeTitle(title: string, tag: string): boolean {
  const lowerTitle = title.toLowerCase();
  const lowerTag = tag.toLowerCase();
  const hasKeyword =
    lowerTitle.includes("toc") ||
    lowerTitle.includes("index") ||
    lowerTitle.includes("目录") ||
    lowerTitle.includes("索引");
  return hasKeyword && lowerTitle.includes(lowerTag);
}

export interface WorkspaceHealthServiceDeps {
  readonly documentService: DocumentService;
  readonly kernel: InkadeDbKernel;
  readonly auditService: AuditService;
}

export class WorkspaceHealthService {
  constructor(private readonly deps: WorkspaceHealthServiceDeps) {}

  async scanHealth(
    principal: Principal,
    input: ParsedWorkspaceHealthScanInput,
  ): Promise<WorkspaceHealthScanResult> {
    const rawDocs = await this.deps.documentService.listDocuments(principal, {
      ...(input.spaceId ? { spaceId: input.spaceId } : {}),
      limit: MAX_SCAN_DOCS,
    });

    const activeDocs = rawDocs.filter(
      (doc) =>
        doc.trashedAt === null &&
        (doc.visibility ?? "user") === DOCUMENT_VISIBILITIES.byKey.User &&
        doc.triage?.archived !== true,
    );

    const findings: WorkspaceHealthFinding[] = [];
    const groupedDuplicateIds = new Set<string>();

    // 1. Duplicate documents by normalized sourceUrl or normalized title within the same space
    const byUrl = new Map<string, DocumentSummary[]>();
    const byTitle = new Map<string, DocumentSummary[]>();
    for (const doc of activeDocs) {
      const normUrl = doc.sourceUrl ? normalizeClipUrl(doc.sourceUrl) : null;
      if (normUrl) {
        const key = `${doc.spaceId}::url::${normUrl}`;
        const list = byUrl.get(key) ?? [];
        list.push(doc);
        byUrl.set(key, list);
      }
      if (doc.kind !== DOCUMENT_KINDS.byKey.Outline && doc.title.trim()) {
        const normTitle = normalizeTitle(doc.title);
        const key = `${doc.spaceId}::title::${normTitle}`;
        const list = byTitle.get(key) ?? [];
        list.push(doc);
        byTitle.set(key, list);
      }
    }

    const emitDuplicateGroup = (
      groupId: string,
      docs: readonly DocumentSummary[],
      reasonLabel: string,
    ) => {
      if (docs.length < 2) return;
      const nonOutline = docs.filter((d) => d.kind !== DOCUMENT_KINDS.byKey.Outline);
      if (nonOutline.length < 2) return;
      const sorted = [...nonOutline].sort((a, b) => {
        const lenDiff = b.excerpt.length - a.excerpt.length;
        if (lenDiff !== 0) return lenDiff;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
      const sig = sorted.map((d) => d.id).sort().join(",");
      if (groupedDuplicateIds.has(sig)) return;
      groupedDuplicateIds.add(sig);

      const primary = sorted[0];
      if (!primary) return;
      findings.push({
        id: groupId,
        kind: WORKSPACE_HEALTH_ISSUE_KINDS.byKey.DuplicateDocs,
        spaceId: primary.spaceId,
        title: primary.title,
        summary: `${sorted.length} documents share the same ${reasonLabel}`,
        suggestedAction: WORKSPACE_HEALTH_ACTIONS.byKey.MergeDuplicates,
        primaryDocumentId: primary.id,
        documents: sorted.map((doc) => toFindingDoc(doc, reasonLabel)),
      });
    };

    let dupIdx = 0;
    for (const docs of byUrl.values()) {
      if (docs.length >= 2) {
        dupIdx += 1;
        emitDuplicateGroup(`dup_url_${dupIdx}`, docs, "source URL");
      }
    }
    for (const docs of byTitle.values()) {
      if (docs.length >= 2) {
        dupIdx += 1;
        emitDuplicateGroup(`dup_title_${dupIdx}`, docs, "title");
      }
    }

    // 2. Broken outgoing wikilinks or stale unread clips
    const staleCutoffMs = Date.now() - input.staleDays * 24 * 60 * 60 * 1000;
    const staleOrBrokenBySpace = new Map<SpaceId, WorkspaceHealthFindingDoc[]>();
    const nonOutlineDocs = activeDocs.filter((doc) => doc.kind !== DOCUMENT_KINDS.byKey.Outline);
    const brokenCountsByDocId = new Map<DocumentId, number>();

    for (let i = 0; i < nonOutlineDocs.length; i += OUTGOING_LINKS_BATCH_SIZE) {
      const slice = nonOutlineDocs.slice(i, i + OUTGOING_LINKS_BATCH_SIZE);
      const linksList = await Promise.all(
        slice.map((doc) =>
          this.deps.kernel.object.listOutgoingLinks(principal.workspaceId, "document", doc.id),
        ),
      );
      slice.forEach((doc, idx) => {
        brokenCountsByDocId.set(doc.id, (linksList[idx] ?? []).filter((link) => link.dstId === null).length);
      });
    }

    for (const doc of nonOutlineDocs) {
      const reasons: string[] = [];
      const brokenCount = brokenCountsByDocId.get(doc.id) ?? 0;
      if (brokenCount > 0) {
        reasons.push(`${brokenCount} unresolved wikilink(s)`);
      }

      const updatedMs = Date.parse(doc.updatedAt);
      if (
        doc.kind === DOCUMENT_KINDS.byKey.Clip &&
        !doc.pinned &&
        Number.isFinite(updatedMs) &&
        updatedMs < staleCutoffMs
      ) {
        reasons.push(`stale clip (>${input.staleDays}d)`);
      }

      if (reasons.length > 0) {
        const list = staleOrBrokenBySpace.get(doc.spaceId) ?? [];
        list.push(toFindingDoc(doc, reasons.join(" · ")));
        staleOrBrokenBySpace.set(doc.spaceId, list);
      }
    }

    for (const [spaceId, docs] of staleOrBrokenBySpace.entries()) {
      findings.push({
        id: `stale_broken_${spaceId}`,
        kind: WORKSPACE_HEALTH_ISSUE_KINDS.byKey.BrokenLinksOrStale,
        spaceId,
        title: `${docs.length} stale or broken-link note(s)`,
        summary: `${docs.length} document(s) have unresolved links or stale unread clips`,
        suggestedAction: WORKSPACE_HEALTH_ACTIONS.byKey.ArchiveStale,
        documents: docs,
      });
    }

    // 3. Topic clusters (>=5 docs sharing a tag in a space without an existing TOC/index note)
    const docsBySpaceTag = new Map<string, { spaceId: SpaceId; tag: string; docs: DocumentSummary[] }>();
    const docsBySpace = new Map<SpaceId, DocumentSummary[]>();
    for (const doc of activeDocs) {
      const spaceList = docsBySpace.get(doc.spaceId) ?? [];
      spaceList.push(doc);
      docsBySpace.set(doc.spaceId, spaceList);

      for (const rawTag of doc.tags) {
        const tag = rawTag.trim();
        if (!tag || HEALTH_SYSTEM_TAGS.has(tag.toLowerCase())) {
          continue;
        }
        const key = `${doc.spaceId}::${tag.toLowerCase()}`;
        const bucket = docsBySpaceTag.get(key) ?? { spaceId: doc.spaceId, tag, docs: [] };
        bucket.docs.push(doc);
        docsBySpaceTag.set(key, bucket);
      }
    }

    for (const { spaceId, tag, docs } of docsBySpaceTag.values()) {
      if (docs.length < MIN_TOPIC_CLUSTER_SIZE) continue;
      const spaceDocs = docsBySpace.get(spaceId) ?? [];
      const alreadyHasToc = spaceDocs.some((d) => isTocLikeTitle(d.title, tag));
      if (alreadyHasToc) continue;

      const tocTitle = `${tag} TOC`;
      findings.push({
        id: `topic_toc_${spaceId}_${tag.toLowerCase()}`,
        kind: WORKSPACE_HEALTH_ISSUE_KINDS.byKey.TopicClusterToc,
        spaceId,
        title: `#${tag} (${docs.length})`,
        summary: `${docs.length} documents tagged #${tag} without a topic index note`,
        suggestedAction: WORKSPACE_HEALTH_ACTIONS.byKey.CreateTopicToc,
        suggestedTocTitle: tocTitle,
        tag,
        documents: docs.slice(0, 25).map((doc) => toFindingDoc(doc, `#${tag}`)),
      });
    }

    const counts = {
      duplicate_docs: findings.filter((f) => f.kind === WORKSPACE_HEALTH_ISSUE_KINDS.byKey.DuplicateDocs).length,
      broken_links_or_stale: findings.filter((f) => f.kind === WORKSPACE_HEALTH_ISSUE_KINDS.byKey.BrokenLinksOrStale).length,
      topic_cluster_toc: findings.filter((f) => f.kind === WORKSPACE_HEALTH_ISSUE_KINDS.byKey.TopicClusterToc).length,
    };

    return {
      scannedAt: new Date().toISOString(),
      scannedDocumentCount: activeDocs.length,
      staleDays: input.staleDays,
      counts,
      findings,
    };
  }

  async applyHealthAction(
    principal: Principal,
    input: ParsedWorkspaceHealthApplyInput,
    execCtx?: ExecutionContext,
  ): Promise<WorkspaceHealthApplyResult> {
    assertNonEmptyWritePrincipal(principal, "apply library health actions");

    const batchId = createId(ID_PREFIXES.auditBatch);
    const transport = execCtx?.transport ?? "rest";
    // The nested `createDocument`/`updateDocument` calls must inherit the outer post-commit queue and
    // SSE suppression; otherwise `POST /maintenance/health-apply` emits SSE and reindex triggers from
    // inside `withTx` before the transaction commits.
    const batchDocCtx = createExecutionContext({
      transport,
      batchId,
      executionMode: EXECUTION_MODES.byKey.Autonomous,
      bridgeContext: execCtx?.bridgeContext,
      ...(execCtx?.postCommit !== undefined ? { postCommit: execCtx.postCommit } : {}),
      ...(execCtx?.suppressSse !== undefined ? { suppressSse: execCtx.suppressSse } : {}),
    });

    if (execCtx?.auditSink) {
      execCtx.auditSink.recorded = true;
    }

    const handler = HEALTH_ACTION_HANDLERS[input.action];
    return handler({
      deps: this.deps,
      principal,
      input,
      batchId,
      transport,
      batchDocCtx,
    });
  }
}

interface HealthActionContext {
  readonly deps: WorkspaceHealthServiceDeps;
  readonly principal: Principal;
  readonly input: ParsedWorkspaceHealthApplyInput;
  readonly batchId: ReturnType<typeof createId<"bat">>;
  readonly transport: ExecutionContext["transport"];
  readonly batchDocCtx: ExecutionContext;
}

type HealthActionHandler = (ctx: HealthActionContext) => Promise<WorkspaceHealthApplyResult>;

async function applyCreateTopicToc(
  ctx: HealthActionContext,
): Promise<WorkspaceHealthApplyResult> {
  const { deps, principal, input, batchId, transport, batchDocCtx } = ctx;
  const loaded = [];
  for (const docId of input.documentIds) {
    loaded.push(await deps.documentService.getDocument(principal, docId));
  }

  const tocTitle =
    input.tocTitle?.trim() || (input.tag ? `${input.tag} TOC` : "Topic Index");
  const lines = [
    `# ${tocTitle}`,
    "",
    ...(input.tag ? [`Topic tag: #${input.tag}`, ""] : []),
    ...loaded.map((doc) => {
      const snippet = doc.excerpt.trim().slice(0, 120);
      return snippet ? `- [[${doc.title}]] — ${snippet}` : `- [[${doc.title}]]`;
    }),
    "",
  ];

  const created = await deps.documentService.createDocument(
    principal,
    {
      spaceId: input.spaceId,
      kind: DOCUMENT_KINDS.byKey.Article,
      title: tocTitle,
      contentMarkdown: lines.join("\n"),
      tags: input.tag ? [input.tag, "toc"] : ["toc"],
    },
    withSuppressedAudit(batchDocCtx),
  );

  const afterRev = await deps.kernel.proseTree.getRevision(created.id, created.version);
  await deps.auditService.recordCapturedEvent(
    principal,
    {
      transport,
      action: "maintenance.document.create",
      resource: `document:${created.id}`,
      spaceId: created.spaceId,
      documentId: created.id,
      beforeRevisionId: null,
      afterRevisionId: afterRev?.id ?? null,
      summary: `Health audit created topic TOC "${created.title}" (${loaded.length} links)`,
      reversible: true,
      batchId,
      executionMode: EXECUTION_MODES.byKey.Autonomous,
    },
    batchDocCtx,
  );

  return {
    batchId,
    action: input.action,
    affectedDocumentIds: [created.id],
    createdDocumentId: created.id,
    summary: `Created topic index "${created.title}" linking ${loaded.length} document(s)`,
  };
}

async function applyMergeDuplicates(
  ctx: HealthActionContext,
): Promise<WorkspaceHealthApplyResult> {
  const { deps, principal, input, batchId, batchDocCtx } = ctx;
  const uniqueIds = [...new Set(input.documentIds)];
  if (uniqueIds.length < 2) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "merge_duplicates requires at least 2 distinct documents",
    );
  }
  const primaryId = input.primaryDocumentId ?? uniqueIds[0];
  if (!primaryId || !uniqueIds.includes(primaryId)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "primaryDocumentId must be included in documentIds",
    );
  }

  const primaryDoc = await deps.documentService.getDocument(principal, primaryId);
  if (primaryDoc.kind === DOCUMENT_KINDS.byKey.Outline) {
    throw new InkadeError("VALIDATION_ERROR", "Cannot merge outline documents");
  }

  const secondaryDocs = [];
  for (const docId of uniqueIds) {
    if (docId === primaryId) continue;
    const sec = await deps.documentService.getDocument(principal, docId);
    if (sec.kind === DOCUMENT_KINDS.byKey.Outline) {
      throw new InkadeError("VALIDATION_ERROR", "Cannot merge outline documents");
    }
    secondaryDocs.push(sec);
  }

  const mergedBlocks = secondaryDocs.map((sec) => {
    const sourceLine = sec.sourceUrl ? `\n> Source: ${sec.sourceUrl}\n` : "";
    return `\n\n---\n\n## Merged from: ${sec.title}${sourceLine}\n${sec.contentMarkdown.trim()}`;
  });
  const nextPrimaryMarkdown = `${primaryDoc.contentMarkdown.trimEnd()}${mergedBlocks.join("")}\n`;
  const mergedTags = [
    ...new Set([...primaryDoc.tags, ...secondaryDocs.flatMap((s) => s.tags)]),
  ];

  await deps.documentService.updateDocument(
    principal,
    primaryDoc.id,
    {
      contentMarkdown: nextPrimaryMarkdown,
      tags: mergedTags,
      changeSummary: `Health audit merged ${secondaryDocs.length} duplicate(s) into "${primaryDoc.title}"`,
    },
    batchDocCtx,
  );

  const affectedIds: DocumentId[] = [primaryDoc.id];
  for (const sec of secondaryDocs) {
    const notice = `> Merged into [[${primaryDoc.title}]]\n\n`;
    const nextSecMarkdown = sec.contentMarkdown.startsWith(notice)
      ? sec.contentMarkdown
      : `${notice}${sec.contentMarkdown}`;
    await deps.documentService.updateDocument(
      principal,
      sec.id,
      {
        contentMarkdown: nextSecMarkdown,
        triage: { archived: true },
        changeSummary: `Health audit marked duplicate "${sec.title}" as merged into "${primaryDoc.title}"`,
      },
      batchDocCtx,
    );
    affectedIds.push(sec.id);
  }

  return {
    batchId,
    action: input.action,
    affectedDocumentIds: affectedIds,
    summary: `Merged ${secondaryDocs.length} duplicate(s) into "${primaryDoc.title}"`,
  };
}

async function applyArchiveStale(
  ctx: HealthActionContext,
): Promise<WorkspaceHealthApplyResult> {
  const { deps, principal, input, batchId, batchDocCtx } = ctx;
  const affectedIds: DocumentId[] = [];
  for (const docId of [...new Set(input.documentIds)]) {
    const doc = await deps.documentService.getDocument(principal, docId);
    if (doc.kind === DOCUMENT_KINDS.byKey.Outline) continue;
    const nextMarkdown = doc.contentMarkdown.startsWith(ARCHIVED_MARKER)
      ? doc.contentMarkdown
      : `${ARCHIVED_MARKER}\n${doc.contentMarkdown}`;
    await deps.documentService.updateDocument(
      principal,
      doc.id,
      {
        contentMarkdown: nextMarkdown,
        triage: { archived: true },
        changeSummary: `Health audit archived stale/broken-link note "${doc.title}"`,
      },
      batchDocCtx,
    );
    affectedIds.push(doc.id);
  }

  if (affectedIds.length === 0) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "No eligible non-outline documents to archive",
    );
  }

  return {
    batchId,
    action: input.action,
    affectedDocumentIds: affectedIds,
    summary: `Archived ${affectedIds.length} document(s)`,
  };
}

const HEALTH_ACTION_HANDLERS: Readonly<
  Record<ParsedWorkspaceHealthApplyInput["action"], HealthActionHandler>
> = {
  create_topic_toc: applyCreateTopicToc,
  merge_duplicates: applyMergeDuplicates,
  archive_stale: applyArchiveStale,
};
