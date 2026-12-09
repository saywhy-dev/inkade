import { and, desc, eq, isNull } from "drizzle-orm";
import {
  createId,
  DEFAULT_HOST_KIND,
  ID_PREFIXES,
  InkadeError,
  isPendingExternalThreadId,
  PENDING_THREAD_PREFIX,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type ClaimThreadBindingInput,
  type CreateThreadBindingInput,
  type UpdateThreadBindingInput,
} from "@inkade/core";
import { adeThreadBindings, documents, outlineNodes } from "../../schema/sqlite.ts";
import type {
  ListThreadBindingsOptions,
  ThreadBindingRepo,
} from "../ports/thread-binding.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { mapThreadBindingRow } from "./mappers/index.ts";
import { escapeSqlLike } from "./scope-pushdown.ts";
import { lookupDocumentMetaForSync, recordSyncChangeSync } from "./sync-tracker.ts";

function resolveNextRunningSince(
  nextStatus: AdeThreadStatus,
  explicitRunningSince: string | null | undefined,
  previousStatus: AdeThreadStatus,
  previousRunningSince: string | null,
  fallbackTs: string,
): string | null {
  if (nextStatus !== "running") return null;
  if (explicitRunningSince !== undefined) return explicitRunningSince ?? fallbackTs;
  if (previousStatus === "running") return previousRunningSince ?? fallbackTs;
  return fallbackTs;
}

export class SqliteThreadBindingRepo implements ThreadBindingRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listThreadBindings(
    workspaceId: string,
    options?: ListThreadBindingsOptions,
  ): Promise<readonly AdeThreadBinding[]> {
    return syncToPromise(() => {
      const conditions = [eq(adeThreadBindings.workspaceId, workspaceId)];
      if (options?.documentId) {
        conditions.push(eq(adeThreadBindings.documentId, options.documentId));
      }
      if (options?.nodeId) {
        conditions.push(eq(adeThreadBindings.nodeId, options.nodeId));
      }
      if (options?.status) {
        conditions.push(eq(adeThreadBindings.status, options.status));
      }
      const rows = this.ctx.db
        .select()
        .from(adeThreadBindings)
        .where(and(...conditions))
        .orderBy(desc(adeThreadBindings.lastSyncedAt))
        .all();
      return rows.map(mapThreadBindingRow);
    });
  }

  getThreadBindingById(
    workspaceId: string,
    bindingId: string,
  ): Promise<AdeThreadBinding | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(adeThreadBindings)
        .where(
          and(
            eq(adeThreadBindings.workspaceId, workspaceId),
            eq(adeThreadBindings.id, bindingId),
          ),
        )
        .get();
      return row ? mapThreadBindingRow(row) : null;
    });
  }

  getThreadBindingByExternal(
    workspaceId: string,
    adeKind: string,
    externalThreadId: string,
  ): Promise<AdeThreadBinding | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(adeThreadBindings)
        .where(
          and(
            eq(adeThreadBindings.workspaceId, workspaceId),
            eq(adeThreadBindings.adeKind, adeKind),
            eq(adeThreadBindings.externalThreadId, externalThreadId),
          ),
        )
        .get();
      return row ? mapThreadBindingRow(row) : null;
    });
  }

  upsertThreadBinding(
    workspaceId: string,
    input: CreateThreadBindingInput,
    options?: { readonly id?: string | undefined },
  ): Promise<AdeThreadBinding> {
    return this.ctx.tx.runAtomic(() => {
      const doc = this.ctx.db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, input.documentId)))
        .get();
      if (!doc) {
        throw new InkadeError("NOT_FOUND", `Document "${input.documentId}" not found`);
      }

      const nodeId = input.nodeId ?? null;
      const adeKind = input.adeKind ?? DEFAULT_HOST_KIND;

      if (nodeId !== null) {
        const node = this.ctx.db
          .select({ id: outlineNodes.id })
          .from(outlineNodes)
          .where(
            and(
              eq(outlineNodes.documentId, input.documentId),
              eq(outlineNodes.id, nodeId),
              isNull(outlineNodes.deletedAt),
            ),
          )
          .get();
        if (!node) {
          throw new InkadeError("NOT_FOUND", `Outline node "${nodeId}" not found`);
        }
      }

      const existing = this.ctx.db
        .select()
        .from(adeThreadBindings)
        .where(
          and(
            eq(adeThreadBindings.workspaceId, workspaceId),
            eq(adeThreadBindings.adeKind, adeKind),
            eq(adeThreadBindings.externalThreadId, input.externalThreadId),
          ),
        )
        .get();

      const ts = nowIso();
      if (existing) {
        const nextStatus = input.status ?? existing.status;
        const nextRunningSince = resolveNextRunningSince(
          nextStatus,
          input.runningSince,
          existing.status,
          existing.runningSince,
          ts,
        );

        this.ctx.db
          .update(adeThreadBindings)
          .set({
            documentId: input.documentId,
            nodeId,
            selectionAnchorJson:
              input.selectionAnchor !== undefined
                ? input.selectionAnchor
                  ? JSON.stringify(input.selectionAnchor)
                  : null
                : existing.selectionAnchorJson,
            externalWorkspaceId:
              input.externalWorkspaceId !== undefined
                ? input.externalWorkspaceId
                : existing.externalWorkspaceId,
            deepLink: input.deepLink !== undefined ? input.deepLink : existing.deepLink,
            title: input.title,
            status: nextStatus,
            runningSince: nextRunningSince,
            lastSummary:
              input.lastSummary !== undefined ? input.lastSummary : existing.lastSummary,
            unreadResult: input.unreadResult ?? existing.unreadResult,
            lastSyncedAt: ts,
            parentBindingId:
              input.parentBindingId !== undefined
                ? input.parentBindingId
                : existing.parentBindingId,
            progressStepsJson:
              input.progressSteps !== undefined
                ? JSON.stringify(input.progressSteps)
                : existing.progressStepsJson,
            pendingApprovalJson:
              input.pendingApproval !== undefined
                ? input.pendingApproval
                  ? JSON.stringify(input.pendingApproval)
                  : null
                : existing.pendingApprovalJson,
            steeringQueueJson:
              input.steeringQueue !== undefined
                ? JSON.stringify(input.steeringQueue)
                : existing.steeringQueueJson,
          })
          .where(eq(adeThreadBindings.id, existing.id))
          .run();

        const refreshed = this.ctx.db
          .select()
          .from(adeThreadBindings)
          .where(eq(adeThreadBindings.id, existing.id))
          .get();
        if (!refreshed) {
          throw new InkadeError("INTERNAL_ERROR", "Failed to read updated thread binding");
        }
        const docMeta = lookupDocumentMetaForSync(this.ctx.sqlite, workspaceId, refreshed.documentId);
        if (docMeta && docMeta.trashedAt === null) {
          recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
            {
              entityType: "thread_binding",
              entityId: refreshed.id,
              op: "put",
              documentId: refreshed.documentId,
              spaceId: docMeta.spaceId,
              kind: docMeta.kind,
              visibility: docMeta.visibility,
              occurredAt: ts,
            },
          ]);
        }
        return mapThreadBindingRow(refreshed);
      }

      const bindingId = options?.id ?? createId(ID_PREFIXES.threadBinding);
      const initialStatus = input.status ?? "queued";
      const row: typeof adeThreadBindings.$inferSelect = {
        id: bindingId,
        workspaceId,
        documentId: input.documentId,
        nodeId,
        selectionAnchorJson: input.selectionAnchor ? JSON.stringify(input.selectionAnchor) : null,
        adeKind,
        externalWorkspaceId: input.externalWorkspaceId ?? null,
        externalThreadId: input.externalThreadId,
        deepLink: input.deepLink ?? null,
        title: input.title,
        status: initialStatus,
        lastSummary: input.lastSummary ?? null,
        unreadResult: input.unreadResult ?? false,
        lastSyncedAt: ts,
        createdAt: ts,
        runningSince: initialStatus === "running" ? (input.runningSince ?? ts) : null,
        parentBindingId: input.parentBindingId ?? null,
        progressStepsJson: input.progressSteps ? JSON.stringify(input.progressSteps) : null,
        pendingApprovalJson: input.pendingApproval ? JSON.stringify(input.pendingApproval) : null,
        steeringQueueJson: input.steeringQueue ? JSON.stringify(input.steeringQueue) : null,
      };
      this.ctx.db.insert(adeThreadBindings).values(row).run();
      const docMeta = lookupDocumentMetaForSync(this.ctx.sqlite, workspaceId, row.documentId);
      if (docMeta && docMeta.trashedAt === null) {
        recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
          {
            entityType: "thread_binding",
            entityId: row.id,
            op: "put",
            documentId: row.documentId,
            spaceId: docMeta.spaceId,
            kind: docMeta.kind,
            visibility: docMeta.visibility,
            occurredAt: ts,
          },
        ]);
      }
      return mapThreadBindingRow(row);
    });
  }

  updateThreadBinding(
    workspaceId: string,
    bindingId: string,
    input: UpdateThreadBindingInput,
  ): Promise<AdeThreadBinding> {
    return this.ctx.tx.runAtomic(() => {
      const current = this.ctx.db
        .select()
        .from(adeThreadBindings)
        .where(
          and(
            eq(adeThreadBindings.workspaceId, workspaceId),
            eq(adeThreadBindings.id, bindingId),
          ),
        )
        .get();
      if (!current) {
        throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
      }

      const ts = input.lastSyncedAt ?? nowIso();
      const nextStatus = input.status ?? current.status;
      const nextRunningSince = resolveNextRunningSince(
        nextStatus,
        input.runningSince,
        current.status,
        current.runningSince,
        ts,
      );

      this.ctx.db
        .update(adeThreadBindings)
        .set({
          title: input.title ?? current.title,
          status: nextStatus,
          runningSince: nextRunningSince,
          deepLink: input.deepLink !== undefined ? input.deepLink : current.deepLink,
          lastSummary: input.lastSummary !== undefined ? input.lastSummary : current.lastSummary,
          unreadResult: input.unreadResult ?? current.unreadResult,
          lastSyncedAt: ts,
          parentBindingId:
            input.parentBindingId !== undefined ? input.parentBindingId : current.parentBindingId,
          progressStepsJson:
            input.progressSteps !== undefined
              ? JSON.stringify(input.progressSteps)
              : current.progressStepsJson,
          pendingApprovalJson:
            input.pendingApproval !== undefined
              ? input.pendingApproval
                ? JSON.stringify(input.pendingApproval)
                : null
              : current.pendingApprovalJson,
          steeringQueueJson:
            input.steeringQueue !== undefined
              ? JSON.stringify(input.steeringQueue)
              : current.steeringQueueJson,
        })
        .where(eq(adeThreadBindings.id, bindingId))
        .run();

      const updated = this.ctx.db
        .select()
        .from(adeThreadBindings)
        .where(eq(adeThreadBindings.id, bindingId))
        .get();
      if (!updated) {
        throw new InkadeError("INTERNAL_ERROR", "Failed to read updated thread binding");
      }
      const docMeta = lookupDocumentMetaForSync(this.ctx.sqlite, workspaceId, updated.documentId);
      if (docMeta && docMeta.trashedAt === null) {
        recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
          {
            entityType: "thread_binding",
            entityId: updated.id,
            op: "put",
            documentId: updated.documentId,
            spaceId: docMeta.spaceId,
            kind: docMeta.kind,
            visibility: docMeta.visibility,
            occurredAt: ts,
          },
        ]);
      }
      return mapThreadBindingRow(updated);
    });
  }

  claimThreadBinding(
    workspaceId: string,
    bindingId: string,
    input: ClaimThreadBindingInput,
  ): Promise<AdeThreadBinding> {
    return this.ctx.tx.runAtomic(() => {
      const current = this.ctx.db
        .select()
        .from(adeThreadBindings)
        .where(
          and(
            eq(adeThreadBindings.workspaceId, workspaceId),
            eq(adeThreadBindings.id, bindingId),
          ),
        )
        .get();
      if (!current) {
        throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
      }

      if (!isPendingExternalThreadId(current.externalThreadId)) {
        throw new InkadeError(
          "CONFLICT",
          `Thread binding "${bindingId}" has already been claimed (${current.externalThreadId})`,
        );
      }

      const targetAdeKind = input.adeKind ?? current.adeKind;
      const duplicate = this.ctx.db
        .select({ id: adeThreadBindings.id })
        .from(adeThreadBindings)
        .where(
          and(
            eq(adeThreadBindings.workspaceId, workspaceId),
            eq(adeThreadBindings.adeKind, targetAdeKind),
            eq(adeThreadBindings.externalThreadId, input.externalThreadId),
          ),
        )
        .get();
      if (duplicate && duplicate.id !== bindingId) {
        throw new InkadeError(
          "CONFLICT",
          `External thread "${input.externalThreadId}" is already bound`,
        );
      }

      const ts = nowIso();
      const targetStatus = input.status ?? "running";
      const result = this.ctx.sqlite
        .query(
          `UPDATE ade_thread_bindings
           SET ade_kind = ?,
               external_thread_id = ?,
               external_workspace_id = COALESCE(?, external_workspace_id),
               deep_link = COALESCE(?, deep_link),
               status = COALESCE(?, status),
               last_summary = COALESCE(?, last_summary),
               last_synced_at = ?,
               running_since = CASE
                 WHEN COALESCE(?, status) = 'running' THEN COALESCE(running_since, ?)
                 ELSE NULL
               END
           WHERE id = ? AND workspace_id = ? AND external_thread_id LIKE ? ESCAPE '\\'`,
        )
        .run(
          targetAdeKind,
          input.externalThreadId,
          input.externalWorkspaceId ?? null,
          input.deepLink ?? null,
          targetStatus,
          input.lastSummary ?? null,
          ts,
          targetStatus,
          ts,
          bindingId,
          workspaceId,
          `${escapeSqlLike(PENDING_THREAD_PREFIX)}%`,
        );

      if (result.changes !== 1) {
        throw new InkadeError(
          "CONFLICT",
          `Thread binding "${bindingId}" was claimed concurrently`,
        );
      }

      const updated = this.ctx.db
        .select()
        .from(adeThreadBindings)
        .where(eq(adeThreadBindings.id, bindingId))
        .get();
      if (!updated) {
        throw new InkadeError("INTERNAL_ERROR", "Failed to read claimed thread binding");
      }
      const docMeta = lookupDocumentMetaForSync(this.ctx.sqlite, workspaceId, updated.documentId);
      if (docMeta && docMeta.trashedAt === null) {
        recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
          {
            entityType: "thread_binding",
            entityId: updated.id,
            op: "put",
            documentId: updated.documentId,
            spaceId: docMeta.spaceId,
            kind: docMeta.kind,
            visibility: docMeta.visibility,
            occurredAt: ts,
          },
        ]);
      }
      return mapThreadBindingRow(updated);
    });
  }

  deleteThreadBinding(workspaceId: string, bindingId: string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select({ id: adeThreadBindings.id, documentId: adeThreadBindings.documentId })
        .from(adeThreadBindings)
        .where(
          and(
            eq(adeThreadBindings.workspaceId, workspaceId),
            eq(adeThreadBindings.id, bindingId),
          ),
        )
        .get();
      if (!existing) {
        throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
      }
      const docMeta = lookupDocumentMetaForSync(this.ctx.sqlite, workspaceId, existing.documentId);
      this.ctx.db.delete(adeThreadBindings).where(eq(adeThreadBindings.id, bindingId)).run();
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "thread_binding",
          entityId: bindingId,
          op: "del",
          documentId: existing.documentId,
          spaceId: docMeta?.spaceId ?? null,
        },
      ]);
    });
  }
}
