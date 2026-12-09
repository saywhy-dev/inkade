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
             (id, workspace_id, principal_id, scope, key, resource_id, response_json, status, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, 'pending', ?, ?)
           ON CONFLICT (workspace_id, principal_id, scope, key) DO NOTHING`,
        )
        .run(
          input.id,
          input.workspaceId,
          input.principalId,
          input.scope,
          input.key,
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
      this.ctx.db
        .update(idempotencyKeys)
        .set({
          resourceId: input.resourceId,
          responseJson: input.responseJson,
          status: "completed",
        })
        .where(this.scopeWhere(input))
        .run();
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
