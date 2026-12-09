import { and, eq, lt } from "drizzle-orm";
import type { WorkspaceId } from "@inkade/core";
import { idempotencyKeys } from "../../schema/sqlite.ts";
import type {
  ClaimIdempotencyKeyInput,
  ClaimIdempotencyKeyResult,
  CompleteIdempotencyKeyInput,
  IdempotencyKeyRecord,
  IdempotencyRepo,
  IdempotencyScope,
} from "../ports/idempotency.port.ts";
import { syncToPromise, type SqliteRepoContext } from "./helpers.ts";

function mapRow(row: typeof idempotencyKeys.$inferSelect): IdempotencyKeyRecord {
  return {
    id: row.id,
    requestHash: row.requestHash ?? null,
    workspaceId: row.workspaceId as WorkspaceId,
    principalId: row.principalId,
    scope: row.scope,
    key: row.key,
    resourceId: row.resourceId ?? null,
    responseJson: row.responseJson ?? null,
    status: row.status === "completed" ? "completed" : "pending",
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    pendingExpiresAt: row.pendingExpiresAt ?? null,
    claimToken: row.claimToken ?? null,
  };
}

export class SqliteIdempotencyRepo implements IdempotencyRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  private scopeWhere(scope: IdempotencyScope) {
    return and(
      eq(idempotencyKeys.workspaceId, scope.workspaceId),
      eq(idempotencyKeys.principalId, scope.principalId),
      eq(idempotencyKeys.scope, scope.scope),
      eq(idempotencyKeys.key, scope.key),
    );
  }

  find(scope: IdempotencyScope): Promise<IdempotencyKeyRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db.select().from(idempotencyKeys).where(this.scopeWhere(scope)).get();
      return row ? mapRow(row) : null;
    });
  }

  claim(input: ClaimIdempotencyKeyInput): Promise<ClaimIdempotencyKeyResult> {
    return syncToPromise(() => {
      // Atomic claim: the unique index makes exactly one concurrent caller win.
      this.ctx.sqlite
        .query(
          `INSERT INTO idempotency_keys
             (id, workspace_id, principal_id, scope, key, request_hash, resource_id, response_json,
              status, created_at, expires_at, pending_expires_at, claim_token)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 'pending', ?, ?, ?, ?)
           ON CONFLICT (workspace_id, principal_id, scope, key) DO NOTHING`,
        )
        .run(
          input.id,
          input.workspaceId,
          input.principalId,
          input.scope,
          input.key,
          input.requestHash,
          input.createdAt,
          input.expiresAt,
          input.pendingExpiresAt,
          input.claimToken,
        );

      let row = this.ctx.db
        .select()
        .from(idempotencyKeys)
        .where(this.scopeWhere(input))
        .get();
      if (!row) {
        throw new Error("idempotency claim row vanished after upsert");
      }
      if (row.id === input.id) {
        return { claimed: true, record: mapRow(row) };
      }
      if (row.status === "completed") {
        return { claimed: false, record: mapRow(row) };
      }

      // Stale-lease reclaim: a crashed owner that never completed leaves a `pending` row behind.
      // Reclaim atomically only when its short lease has elapsed (or, for legacy rows written
      // before the lease column existed, when `created_at` is older than the lease window).
      // `id = ?` guards against two reclaimers racing; the loser observes the winner's row.
      const nowIso = new Date().toISOString();
      const reclaim = this.ctx.sqlite
        .query(
          `UPDATE idempotency_keys
           SET id = ?, request_hash = ?, created_at = ?, expires_at = ?,
               pending_expires_at = ?, claim_token = ?, resource_id = NULL, response_json = NULL
           WHERE workspace_id = ? AND principal_id = ? AND scope = ? AND key = ?
             AND status = 'pending' AND id = ?
             AND (
               (pending_expires_at IS NOT NULL AND pending_expires_at < ?)
               OR (pending_expires_at IS NULL AND created_at < ?)
             )`,
        )
        .run(
          input.id,
          input.requestHash,
          input.createdAt,
          input.expiresAt,
          input.pendingExpiresAt,
          input.claimToken,
          input.workspaceId,
          input.principalId,
          input.scope,
          input.key,
          row.id,
          nowIso,
          input.staleBeforeIso,
        );
      if (reclaim.changes === 1) {
        row = this.ctx.db
          .select()
          .from(idempotencyKeys)
          .where(this.scopeWhere(input))
          .get();
        if (!row) {
          throw new Error("idempotency claim row vanished after reclaim");
        }
      }
      return { claimed: row.id === input.id, record: mapRow(row) };
    });
  }

  complete(input: CompleteIdempotencyKeyInput): Promise<void> {
    return syncToPromise(() => {
      // Conditional completion stops a stale slower writer from overwriting a newer claim:
      // only the caller that still owns the pending row may publish its response.
      const result = this.ctx.sqlite
        .query(
          `UPDATE idempotency_keys
           SET resource_id = ?, response_json = ?, status = 'completed'
           WHERE workspace_id = ? AND principal_id = ? AND scope = ? AND key = ?
             AND request_hash = ? AND claim_token = ? AND status = 'pending'`,
        )
        .run(
          input.resourceId,
          input.responseJson,
          input.workspaceId,
          input.principalId,
          input.scope,
          input.key,
          input.requestHash,
          input.claimToken,
        );
      if (result.changes !== 1) {
        throw new Error("idempotency claim is no longer pending; refusing to overwrite completed row");
      }
    });
  }

  release(scope: IdempotencyScope, claimToken?: string): Promise<void> {
    return syncToPromise(() => {
      if (claimToken === undefined) {
        this.ctx.db.delete(idempotencyKeys).where(this.scopeWhere(scope)).run();
        return;
      }
      this.ctx.sqlite
        .query(
          `DELETE FROM idempotency_keys
           WHERE workspace_id = ? AND principal_id = ? AND scope = ? AND key = ?
             AND status = 'pending' AND claim_token = ?`,
        )
        .run(scope.workspaceId, scope.principalId, scope.scope, scope.key, claimToken);
    });
  }

  purgeExpired(nowIso: string): Promise<number> {
    return syncToPromise(() => {
      const before = this.ctx.sqlite.query("SELECT COUNT(*) AS n FROM idempotency_keys").get() as
        | { n: number }
        | null;
      this.ctx.db.delete(idempotencyKeys).where(lt(idempotencyKeys.expiresAt, nowIso)).run();
      const after = this.ctx.sqlite.query("SELECT COUNT(*) AS n FROM idempotency_keys").get() as
        | { n: number }
        | null;
      return Math.max(0, (before?.n ?? 0) - (after?.n ?? 0));
    });
  }
}
