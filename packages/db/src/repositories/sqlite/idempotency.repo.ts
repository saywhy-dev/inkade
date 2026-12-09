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
             (id, workspace_id, principal_id, scope, key, request_hash, resource_id, response_json, status, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 'pending', ?, ?)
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
        );

      const row = this.ctx.db
        .select()
        .from(idempotencyKeys)
        .where(this.scopeWhere(input))
        .get();
      if (!row) {
        throw new Error("idempotency claim row vanished after upsert");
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
             AND request_hash = ? AND status = 'pending'`,
        )
        .run(
          input.resourceId,
          input.responseJson,
          input.workspaceId,
          input.principalId,
          input.scope,
          input.key,
          input.requestHash,
        );
      if (result.changes !== 1) {
        throw new Error("idempotency claim is no longer pending; refusing to overwrite completed row");
      }
    });
  }

  release(scope: IdempotencyScope): Promise<void> {
    return syncToPromise(() => {
      this.ctx.db.delete(idempotencyKeys).where(this.scopeWhere(scope)).run();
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
