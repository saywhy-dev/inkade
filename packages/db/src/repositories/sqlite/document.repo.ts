import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  isSystemSpaceId,
  isValidDailyDate,
  normalizeClipUrl,
  parseDocumentOnceCached,
  resolveDocumentDisplayTitle,
  type ActorType,
  type CreateDocumentInput,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type DocumentTriageState,
  type UpdateDocumentInput,
} from "@inkade/core";
import { documentRevisions, documents, documentTriage } from "../../schema/sqlite.ts";
import type {
  CreateDocumentOptions,
  DocumentRepo,
  FindDocumentBySourceUrlOptions,
  ListDocumentsOptions,
  UpdateDocumentOptions,
} from "../ports/document.port.ts";
import {
  buildDocumentListConditions,
  buildDocumentListOrder,
  DOCUMENT_SUMMARY_COLUMNS,
  encodeOptionalJson,
  finalizeCreatedDocumentSync,
  requireDocumentSync,
  requireSpaceSync,
  restoreActiveOutlineNodesFtsSync,
  syncDocumentOutgoingLinksSync,
} from "./document-helpers.ts";
import {
  recordRestoredDocumentChildrenSync,
  recordSyncChangeSync,
  updateDocumentChildrenSpaceInChecksumsSync,
} from "./sync-tracker.ts";
import {
  addDocumentTagsSync,
  computeUniqueDocumentSlugSync,
  deleteDocumentFtsSync,
  loadTagsForDocumentsSync,
  loadTriageForDocumentsSync,
  nowIso,
  replaceDocumentTagsSync,
  resolvePendingIncomingLinksSync,
  syncToPromise,
  upsertFtsEntrySync,
  type SqliteRepoContext,
} from "./helpers.ts";
import {
  mapDocumentRow,
  mapDocumentSummaryRow,
  type DocumentSummaryRow,
} from "./mappers/index.ts";
import { escapeSqlLike } from "./scope-pushdown.ts";
import {
  deleteDocumentTasksSync,
  syncDocumentTasksForDocumentSync,
  updateDocumentTasksMetadataSync,
} from "./task-sync-helpers.ts";

export class SqliteDocumentRepo implements DocumentRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  private hydrateDocumentRowsSync<T extends DocumentSummaryRow, R>(
    rows: readonly T[],
    mapper: (row: T, tags: readonly string[], triage?: DocumentTriageState) => R,
  ): R[] {
    if (rows.length === 0) return [];
    const docIds = rows.map((r) => r.id);
    const tagsMap = loadTagsForDocumentsSync(this.ctx.db, docIds);
    const triageMap = loadTriageForDocumentsSync(this.ctx.db, docIds);
    return rows.map((row) =>
      mapper(row, tagsMap.get(row.id) ?? [], triageMap.get(row.id)),
    );
  }

  private hydrateDocumentRowSync(
    row: typeof documents.$inferSelect,
    tagsOverride?: readonly string[],
  ): DocumentRecord {
    const tags =
      tagsOverride ?? (loadTagsForDocumentsSync(this.ctx.db, [row.id]).get(row.id) ?? []);
    const triage = loadTriageForDocumentsSync(this.ctx.db, [row.id]).get(row.id);
    return mapDocumentRow(row, tags, triage);
  }

  listDocumentSummaries(
    workspaceId: string,
    options?: ListDocumentsOptions,
  ): Promise<readonly DocumentSummary[]> {
    return syncToPromise(() => {
      const conditions = buildDocumentListConditions(workspaceId, options);
      if (!conditions) return [];
      let query = this.ctx.db
        .select(DOCUMENT_SUMMARY_COLUMNS)
        .from(documents)
        .where(and(...conditions))
        .orderBy(...buildDocumentListOrder(options))
        .$dynamic();
      if (options?.limit !== null) {
        query = query.limit(options?.limit ?? 100).offset(options?.offset ?? 0);
      }
      return this.hydrateDocumentRowsSync(query.all(), mapDocumentSummaryRow);
    });
  }

  countDocumentSummaries(workspaceId: string, options?: ListDocumentsOptions): Promise<number> {
    return syncToPromise(() => {
      const conditions = buildDocumentListConditions(workspaceId, options);
      if (!conditions) return 0;
      const row = this.ctx.db
        .select({ count: sql<number>`count(*)` })
        .from(documents)
        .where(and(...conditions))
        .get();
      return Number(row?.count ?? 0);
    });
  }

  listDocuments(
    workspaceId: string,
    options?: ListDocumentsOptions,
  ): Promise<readonly DocumentRecord[]> {
    return syncToPromise(() => {
      const conditions = buildDocumentListConditions(workspaceId, options);
      if (!conditions) return [];
      let query = this.ctx.db
        .select()
        .from(documents)
        .where(and(...conditions))
        .orderBy(...buildDocumentListOrder(options))
        .$dynamic();
      if (options?.limit !== null) {
        query = query.limit(options?.limit ?? 100).offset(options?.offset ?? 0);
      }
      return this.hydrateDocumentRowsSync(query.all(), mapDocumentRow);
    });
  }

  getDocumentById(workspaceId: string, documentId: string): Promise<DocumentRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(documents)
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
        .get();
      return row ? this.hydrateDocumentRowSync(row) : null;
    });
  }

  getDocumentBySlug(workspaceId: string, slug: string): Promise<DocumentRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(documents)
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.slug, slug)))
        .get();
      return row ? this.hydrateDocumentRowSync(row) : null;
    });
  }

  findDocumentBySourceUrl(
    workspaceId: string,
    sourceUrl: string,
    options?: FindDocumentBySourceUrlOptions,
  ): Promise<DocumentRecord | null> {
    return syncToPromise(() => {
      const trimmed = sourceUrl.trim();
      if (!trimmed) return null;

      const baseConditions = buildDocumentListConditions(workspaceId, {
        ...(options?.spaceIds !== undefined ? { spaceIds: options.spaceIds } : {}),
        ...(options?.kind !== undefined ? { kind: options.kind } : {}),
        ...(options?.allowedKinds !== undefined ? { allowedKinds: options.allowedKinds } : {}),
        ...(options?.tagAllowlist !== undefined ? { tagAllowlist: options.tagAllowlist } : {}),
        includeTrashed: options?.includeTrashed ?? false,
        includeSystem: options?.includeSystem ?? false,
      });
      if (!baseConditions) return null;

      baseConditions.push(isNotNull(documents.sourceUrl));

      if (!options?.matchNormalized) {
        const lowerTrimmed = trimmed.toLowerCase();
        const row = this.ctx.db
          .select()
          .from(documents)
          .where(
            and(
              ...baseConditions,
              sql`lower(trim(${documents.sourceUrl})) = ${lowerTrimmed}`,
            ),
          )
          .orderBy(desc(documents.updatedAt), asc(documents.id))
          .limit(1)
          .get();
        return row ? this.hydrateDocumentRowSync(row) : null;
      }

      const targetNormalized = normalizeClipUrl(trimmed);
      let likePattern: string | null = null;
      try {
        const parsed = new URL(targetNormalized);
        const proto = escapeSqlLike(parsed.protocol.toLowerCase());
        const host = escapeSqlLike(parsed.hostname.toLowerCase());
        const pathNoTrail = escapeSqlLike(parsed.pathname.replace(/\/+$/, ""));
        likePattern = `${proto}//${host}%${pathNoTrail}%`;
      } catch {
        likePattern = null;
      }

      const matchCond = likePattern
        ? sql`(lower(trim(${documents.sourceUrl})) = ${trimmed.toLowerCase()} OR trim(${documents.sourceUrl}) LIKE ${likePattern} ESCAPE '\\')`
        : sql`lower(trim(${documents.sourceUrl})) = ${targetNormalized.toLowerCase()}`;

      const candidates = this.ctx.db
        .select()
        .from(documents)
        .where(and(...baseConditions, matchCond))
        .orderBy(desc(documents.updatedAt), asc(documents.id))
        .all();

      const matched = candidates.find(
        (candidate) =>
          candidate.sourceUrl !== null &&
          candidate.sourceUrl.trim().length > 0 &&
          normalizeClipUrl(candidate.sourceUrl) === targetNormalized,
      );
      return matched ? this.hydrateDocumentRowSync(matched) : null;
    });
  }

  findActiveDailyDocumentId(workspaceId: string, dailyDate: string): Promise<DocumentId | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(eq(documents.workspaceId, workspaceId), eq(documents.dailyDate, dailyDate), isNull(documents.trashedAt)),
        )
        .get();
      return row ? (row.id as DocumentId) : null;
    });
  }

  getOrCreateDailyOutline(
    workspaceId: string,
    dailySpaceId: string,
    dailyDate: string,
    title?: string,
  ): Promise<{ readonly document: DocumentRecord; readonly created: boolean }> {
    if (!isValidDailyDate(dailyDate)) {
      return Promise.reject(new InkadeError("VALIDATION_ERROR", `Invalid dailyDate "${dailyDate}"`));
    }
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select()
        .from(documents)
        .where(
          and(eq(documents.workspaceId, workspaceId), eq(documents.dailyDate, dailyDate), isNull(documents.trashedAt)),
        )
        .get();
      if (existing) {
        return { document: this.hydrateDocumentRowSync(existing), created: false };
      }
      requireSpaceSync(this.ctx, workspaceId, dailySpaceId);

      const docId = createId(ID_PREFIXES.document);
      const docTitle = title ?? `Daily · ${dailyDate}`;
      const slug = computeUniqueDocumentSlugSync(this.ctx.sqlite, workspaceId, `daily-${dailyDate}`);
      const ts = nowIso();
      const row: typeof documents.$inferSelect = {
        id: docId, workspaceId, spaceId: dailySpaceId, kind: "outline", title: docTitle, slug,
        dailyDate, visibility: "user", trustTier: "owner_authored",
        contentMarkdown: "", contentText: "", excerpt: "",
        sourceUrl: null, sourceMetaJson: null, propertiesJson: null, version: 1, pinned: false,
        unreadAgentUpdate: false, lastEditedByType: "system", trashedAt: null, createdAt: ts, updatedAt: ts,
      };
      this.ctx.db.insert(documents).values(row).run();
      const document = finalizeCreatedDocumentSync(this.ctx, {
        workspaceId, row, tags: [], changeSummary: "Initialized daily outline",
        actorType: "system", actorId: null, outlineSnapshotJson: "[]",
      });
      return { document, created: true };
    });
  }

  createDocument(
    workspaceId: string,
    input: CreateDocumentInput,
    options?: CreateDocumentOptions,
  ): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => {
      requireSpaceSync(this.ctx, workspaceId, input.spaceId);
      if (input.dailyDate) {
        const colliding = this.ctx.db
          .select({ id: documents.id })
          .from(documents)
          .where(
            and(eq(documents.workspaceId, workspaceId), eq(documents.dailyDate, input.dailyDate), isNull(documents.trashedAt)),
          )
          .get();
        if (colliding) {
          throw new InkadeError("CONFLICT", `Active daily outline for "${input.dailyDate}" already exists`);
        }
      }
      const docId = options?.id ?? createId(ID_PREFIXES.document);
      const normalizedTitle = input.title ?? "";
      const contentMarkdown = input.contentMarkdown ?? "";
      const actorType: ActorType = options?.actorType ?? "human";
      const ts = nowIso();
      const visibility =
        options?.visibility ?? (isSystemSpaceId(input.spaceId) ? "system_hidden" : "user");
      const trustTier = options?.trustTier ?? "owner_authored";
      const parsed = parseDocumentOnceCached(contentMarkdown);
      const slugSeed =
        (input.slug ?? normalizedTitle).trim() ||
        resolveDocumentDisplayTitle(
          { title: normalizedTitle, excerpt: parsed.excerpt, contentText: parsed.plainText },
          `draft-${docId.slice(-8)}`,
        );
      const slug = computeUniqueDocumentSlugSync(this.ctx.sqlite, workspaceId, slugSeed);
      const row: typeof documents.$inferSelect = {
        id: docId, workspaceId, spaceId: input.spaceId, kind: input.kind, title: normalizedTitle, slug,
        dailyDate: input.dailyDate ?? null, visibility, trustTier, contentMarkdown,
        contentText: parsed.plainText, excerpt: parsed.excerpt,
        sourceUrl: input.sourceUrl ?? null,
        sourceMetaJson: input.sourceMeta ? JSON.stringify(input.sourceMeta) : null,
        propertiesJson: input.properties ? JSON.stringify(input.properties) : null,
        version: 1, pinned: input.pinned ?? false,
        unreadAgentUpdate: options?.unreadAgentUpdate ?? actorType === "agent",
        lastEditedByType: actorType, trashedAt: null, createdAt: ts, updatedAt: ts,
      };
      this.ctx.db.insert(documents).values(row).run();
      const savedTags = replaceDocumentTagsSync(this.ctx.db, docId, [
        ...(input.tags ?? []),
        ...parsed.inlineTags,
      ]);
      return finalizeCreatedDocumentSync(this.ctx, {
        workspaceId, row, tags: savedTags,
        changeSummary: options?.changeSummary ?? "Initial version",
        actorType, actorId: options?.actorId ?? null,
        outlineSnapshotJson: input.kind === "outline" ? "[]" : null,
        batchId: options?.batchId ?? null,
        executionMode: options?.executionMode ?? "autonomous",
        extractedWikilinks: parsed.wikilinks,
      });
    });
  }

  updateDocument(
    workspaceId: string,
    documentId: string,
    input: UpdateDocumentInput,
    options?: UpdateDocumentOptions,
  ): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => {
      const current = requireDocumentSync(this.ctx, workspaceId, documentId);
      if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
        throw new InkadeError(
          "VERSION_CONFLICT",
          `Version mismatch for document "${documentId}": expected ${input.expectedVersion}, actual ${current.version}`,
          { expectedVersion: input.expectedVersion, actualVersion: current.version },
        );
      }
      const nextSpaceId = input.spaceId ?? current.spaceId;
      if (input.spaceId && input.spaceId !== current.spaceId) requireSpaceSync(this.ctx, workspaceId, input.spaceId);

      const nextTitle = input.title ?? current.title;
      const nextSlug =
        input.slug !== undefined
          ? computeUniqueDocumentSlugSync(this.ctx.sqlite, workspaceId, input.slug, documentId)
          : current.slug;
      const nextMarkdown = input.contentMarkdown ?? current.contentMarkdown;
      const mdChanged = input.contentMarkdown !== undefined && nextMarkdown !== current.contentMarkdown;
      const parsedNext =
        mdChanged || input.tags !== undefined ? parseDocumentOnceCached(nextMarkdown) : null;
      const nextText = mdChanged && parsedNext ? parsedNext.plainText : current.contentText;
      const nextExcerpt = mdChanged && parsedNext ? parsedNext.excerpt : current.excerpt;
      const actorType: ActorType = options?.actorType ?? "human";
      const nextSourceUrl = input.sourceUrl !== undefined ? input.sourceUrl : current.sourceUrl;
      const nextSourceMetaJson = encodeOptionalJson(input.sourceMeta, current.sourceMetaJson);
      const nextPropertiesJson = encodeOptionalJson(input.properties, current.propertiesJson);
      const nextPinned = input.pinned ?? current.pinned;
      const prevTriage =
        input.triage !== undefined
          ? (this.ctx.db
              .select()
              .from(documentTriage)
              .where(eq(documentTriage.documentId, documentId))
              .get() ?? null)
          : null;
      const nextArchived =
        input.triage?.archived ?? Boolean(prevTriage?.archived ?? false);
      const nextSnoozedUntil =
        input.triage?.snoozedUntil !== undefined
          ? input.triage.snoozedUntil
          : (prevTriage?.snoozedUntil ?? null);
      const nextMarkedUnread =
        input.triage?.markedUnread ?? Boolean(prevTriage?.markedUnread ?? false);
      const nextNoteMarkdown =
        input.triage?.noteMarkdown !== undefined
          ? input.triage.noteMarkdown
          : (prevTriage?.noteMarkdown ?? null);
      const triageChanged =
        input.triage !== undefined &&
        (nextArchived !== Boolean(prevTriage?.archived ?? false) ||
          nextSnoozedUntil !== (prevTriage?.snoozedUntil ?? null) ||
          nextMarkedUnread !== Boolean(prevTriage?.markedUnread ?? false) ||
          nextNoteMarkdown !== (prevTriage?.noteMarkdown ?? null));
      const currentTags =
        input.tags !== undefined
          ? (loadTagsForDocumentsSync(this.ctx.db, [documentId]).get(documentId) ?? [])
          : [];
      const tagsChanged =
        input.tags !== undefined &&
        (input.tags.length !== currentTags.length ||
          input.tags.some((tag) => !currentTags.includes(tag)));
      const nextUnread =
        input.unreadAgentUpdate !== undefined
          ? input.unreadAgentUpdate
          : actorType === "agent" && mdChanged
            ? true
            : current.unreadAgentUpdate;
      /**
       * `version` is the document's monotonic optimistic-concurrency token: ANY substantive
       * field change must advance it, not only Markdown edits. Otherwise two clients can hold
       * different titles/tags at the same `version`, and equal-version replica hydration lets a
       * stale local entity overwrite fresher server state. Revision snapshots stay Markdown-only.
       */
      const metadataChanged =
        nextTitle !== current.title ||
        nextSlug !== current.slug ||
        nextSpaceId !== current.spaceId ||
        mdChanged ||
        nextSourceUrl !== current.sourceUrl ||
        nextSourceMetaJson !== current.sourceMetaJson ||
        nextPropertiesJson !== current.propertiesJson ||
        nextPinned !== current.pinned ||
        tagsChanged ||
        triageChanged ||
        (input.unreadAgentUpdate !== undefined &&
          input.unreadAgentUpdate !== current.unreadAgentUpdate) ||
        (options?.trustTier !== undefined && options.trustTier !== current.trustTier);
      const shouldRecordRevision = mdChanged && !options?.skipRevision;
      const nextVersion = metadataChanged ? current.version + 1 : current.version;
      const ts = nowIso();

      this.ctx.db
        .update(documents)
        .set({
          spaceId: nextSpaceId, title: nextTitle, slug: nextSlug, contentMarkdown: nextMarkdown,
          contentText: nextText, excerpt: nextExcerpt,
          sourceUrl: nextSourceUrl,
          sourceMetaJson: nextSourceMetaJson,
          propertiesJson: nextPropertiesJson,
          ...(options?.trustTier !== undefined ? { trustTier: options.trustTier } : {}),
          version: nextVersion, pinned: nextPinned,
          unreadAgentUpdate: nextUnread, lastEditedByType: actorType, updatedAt: ts,
        })
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
        .run();

      if (input.triage !== undefined) {
        this.ctx.db
          .insert(documentTriage)
          .values({
            documentId,
            workspaceId,
            archived: nextArchived,
            snoozedUntil: nextSnoozedUntil,
            markedUnread: nextMarkedUnread,
            noteMarkdown: nextNoteMarkdown,
            updatedAt: ts,
          })
          .onConflictDoUpdate({
            target: documentTriage.documentId,
            set: {
              archived: nextArchived,
              snoozedUntil: nextSnoozedUntil,
              markedUnread: nextMarkedUnread,
              noteMarkdown: nextNoteMarkdown,
              updatedAt: ts,
            },
          })
          .run();
      }

      const inlineTags = parsedNext?.inlineTags ?? [];
      const savedTags =
        input.tags !== undefined
          ? replaceDocumentTagsSync(this.ctx.db, documentId, [...input.tags, ...inlineTags])
          : mdChanged && inlineTags.length > 0
            ? addDocumentTagsSync(this.ctx.sqlite, this.ctx.db, documentId, inlineTags)
            : (loadTagsForDocumentsSync(this.ctx.db, [documentId]).get(documentId) ?? []);

      if (shouldRecordRevision) {
        this.ctx.db
          .insert(documentRevisions)
          .values({
            id: createId(ID_PREFIXES.revision), documentId, version: nextVersion,
            contentMarkdown: nextMarkdown, changeSummary: input.changeSummary ?? null,
            actorType, actorId: options?.actorId ?? null,
            batchId: options?.batchId ?? null,
            executionMode: options?.executionMode ?? "autonomous",
            reversedByAuditId: null,
            createdAt: ts,
          })
          .run();
      }
      if (mdChanged && parsedNext) {
        syncDocumentOutgoingLinksSync(
          this.ctx,
          workspaceId,
          documentId,
          null,
          parsedNext.wikilinks,
        );
      }
      if (nextTitle !== current.title || nextSlug !== current.slug) {
        resolvePendingIncomingLinksSync(this.ctx.sqlite, workspaceId, { id: documentId, slug: nextSlug, title: nextTitle });
      }
      if (current.trashedAt === null) {
        upsertFtsEntrySync(this.ctx.sqlite, {
          entityKey: `doc:${documentId}`, workspaceId, entityType: "document",
          documentId, nodeId: null, spaceId: nextSpaceId, kind: current.kind, title: nextTitle, body: nextText,
        });
          if (nextSpaceId !== current.spaceId) {
          this.ctx.sqlite
            .query("UPDATE search_fts SET space_id = ? WHERE document_id = ? AND entity_type = 'outline_node'")
            .run(nextSpaceId, documentId);
          updateDocumentChildrenSpaceInChecksumsSync(
            this.ctx.sqlite,
            workspaceId,
            documentId,
            nextSpaceId,
          );
        }
        if (mdChanged || input.tags !== undefined || input.spaceId !== undefined) {
          if (current.kind === "outline" && !mdChanged) {
            updateDocumentTasksMetadataSync(this.ctx, documentId, {
              ...(input.spaceId !== undefined ? { spaceId: nextSpaceId } : {}),
              ...(input.tags !== undefined ? { tagsJson: JSON.stringify(savedTags) } : {}),
            });
          } else {
            syncDocumentTasksForDocumentSync(this.ctx, workspaceId, documentId);
          }
        }
        recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
          {
            entityType: "document",
            entityId: documentId,
            op: "put",
            documentId,
            spaceId: nextSpaceId,
            kind: current.kind,
            visibility: current.visibility,
            occurredAt: ts,
          },
        ]);
      }
      return this.hydrateDocumentRowSync(requireDocumentSync(this.ctx, workspaceId, documentId), savedTags);
    });
  }

  trashDocument(workspaceId: string, documentId: string): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => {
      const current = requireDocumentSync(this.ctx, workspaceId, documentId);
      const ts = current.trashedAt ?? nowIso();
      this.ctx.db
        .update(documents)
        .set({ trashedAt: ts, updatedAt: ts })
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
        .run();
      deleteDocumentFtsSync(this.ctx.sqlite, documentId);
      deleteDocumentTasksSync(this.ctx, documentId);
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "document",
          entityId: documentId,
          op: "del",
          documentId,
          spaceId: current.spaceId,
          kind: current.kind,
          visibility: current.visibility,
          occurredAt: ts,
        },
      ]);
      return this.hydrateDocumentRowSync({ ...current, trashedAt: ts, updatedAt: ts });
    });
  }

  restoreDocument(workspaceId: string, documentId: string): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => {
      const current = requireDocumentSync(this.ctx, workspaceId, documentId);
      if (current.dailyDate !== null && current.trashedAt !== null) {
        const colliding = this.ctx.db
          .select({ id: documents.id })
          .from(documents)
          .where(
            and(eq(documents.workspaceId, workspaceId), eq(documents.dailyDate, current.dailyDate), isNull(documents.trashedAt)),
          )
          .get();
        if (colliding && colliding.id !== documentId) {
          throw new InkadeError("CONFLICT", `An active daily outline for "${current.dailyDate}" already exists`);
        }
      }
      const ts = nowIso();
      this.ctx.db
        .update(documents)
        .set({ trashedAt: null, updatedAt: ts })
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
        .run();
      upsertFtsEntrySync(this.ctx.sqlite, {
        entityKey: `doc:${documentId}`, workspaceId, entityType: "document", documentId, nodeId: null,
        spaceId: current.spaceId, kind: current.kind, title: current.title, body: current.contentText,
      });
      restoreActiveOutlineNodesFtsSync(this.ctx, workspaceId, current);
      syncDocumentTasksForDocumentSync(this.ctx, workspaceId, documentId);
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "document",
          entityId: documentId,
          op: "put",
          documentId,
          spaceId: current.spaceId,
          kind: current.kind,
          visibility: current.visibility,
          occurredAt: ts,
        },
      ]);
      recordRestoredDocumentChildrenSync(this.ctx.sqlite, workspaceId, current, ts);
      return this.hydrateDocumentRowSync({ ...current, trashedAt: null, updatedAt: ts });
    });
  }

  hardDeleteDocument(workspaceId: string, documentId: string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const current = requireDocumentSync(this.ctx, workspaceId, documentId);
      deleteDocumentFtsSync(this.ctx.sqlite, documentId);
      this.ctx.db.delete(documents).where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId))).run();
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "document",
          entityId: documentId,
          op: "del",
          documentId,
          spaceId: current.spaceId,
          kind: current.kind,
          visibility: current.visibility,
        },
      ]);
    });
  }

  markDocumentAgentUpdateRead(workspaceId: string, documentId: string): Promise<DocumentRecord> {
    return this.setDocumentUnreadAgentUpdate(workspaceId, documentId, false);
  }

  setDocumentUnreadAgentUpdate(
    workspaceId: string,
    documentId: string,
    unread: boolean,
  ): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => {
      const current = requireDocumentSync(this.ctx, workspaceId, documentId);
      this.ctx.db
        .update(documents)
        .set({ unreadAgentUpdate: unread })
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
        .run();
      if (current.trashedAt === null) {
        recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
          {
            entityType: "document",
            entityId: documentId,
            op: "put",
            documentId,
            spaceId: current.spaceId,
            kind: current.kind,
            visibility: current.visibility,
          },
        ]);
      }
      return this.hydrateDocumentRowSync({ ...current, unreadAgentUpdate: unread });
    });
  }

  addDocumentTags(documentId: string, extraTags: readonly string[]): Promise<readonly string[]> {
    return this.ctx.tx.runAtomic(() => {
      const tags = addDocumentTagsSync(this.ctx.sqlite, this.ctx.db, documentId, extraTags);
      const doc = this.ctx.db
        .select({
          workspaceId: documents.workspaceId,
          spaceId: documents.spaceId,
          kind: documents.kind,
          visibility: documents.visibility,
          trashedAt: documents.trashedAt,
        })
        .from(documents)
        .where(eq(documents.id, documentId))
        .get();
      if (doc && doc.trashedAt === null) {
        recordSyncChangeSync(this.ctx.sqlite, doc.workspaceId, [
          {
            entityType: "document",
            entityId: documentId,
            op: "put",
            documentId,
            spaceId: doc.spaceId,
            kind: doc.kind,
            visibility: doc.visibility,
          },
        ]);
      }
      return tags;
    });
  }
}
