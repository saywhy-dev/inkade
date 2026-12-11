import { and, eq } from "drizzle-orm";
import {
  cloneDefaultUserPreferences,
  jsonRecordSchema,
  mergeUserPreferences,
  parseJsonWithSchema,
  parseUserPreferences,
  type UserPreferences,
  type UserPreferencesPatch,
  type UserPreferencesRecord,
} from "@inkade/core";
import { userPreferences } from "../../schema/sqlite.ts";
import type { PreferencesRepo } from "../ports/preferences.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

function decodeUserPreferencesJson(raw: string): UserPreferences {
  const parsed = parseJsonWithSchema(raw, jsonRecordSchema, null);
  return parsed ? parseUserPreferences(parsed) : cloneDefaultUserPreferences();
}

export class SqlitePreferencesRepo implements PreferencesRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  getUserPreferences(workspaceId: string, principalKey: string): Promise<UserPreferencesRecord> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(userPreferences)
        .where(
          and(
            eq(userPreferences.workspaceId, workspaceId),
            eq(userPreferences.principalKey, principalKey),
          ),
        )
        .get();
      if (!row) return { preferences: cloneDefaultUserPreferences(), updatedAt: null };
      return {
        preferences: decodeUserPreferencesJson(row.prefsJson),
        updatedAt: row.updatedAt,
      };
    });
  }

  upsertUserPreferences(
    workspaceId: string,
    principalKey: string,
    patch: UserPreferencesPatch,
  ): Promise<UserPreferencesRecord> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select()
        .from(userPreferences)
        .where(
          and(
            eq(userPreferences.workspaceId, workspaceId),
            eq(userPreferences.principalKey, principalKey),
          ),
        )
        .get();
      const base = existing ? decodeUserPreferencesJson(existing.prefsJson) : cloneDefaultUserPreferences();
      const next = mergeUserPreferences(base, patch);
      const ts = nowIso();
      const prefsJson = JSON.stringify(next);
      this.ctx.db
        .insert(userPreferences)
        .values({ workspaceId, principalKey, prefsJson, updatedAt: ts })
        .onConflictDoUpdate({
          target: [userPreferences.workspaceId, userPreferences.principalKey],
          set: { prefsJson, updatedAt: ts },
        })
        .run();
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "user_preferences",
          entityId: principalKey,
          op: "put",
          scopeRootType: "user_preferences",
          scopeRootId: principalKey,
          occurredAt: ts,
        },
      ]);
      return { preferences: next, updatedAt: ts };
    });
  }
}

export function createSqlitePreferencesRepo(ctx: SqliteRepoContext): PreferencesRepo {
  return new SqlitePreferencesRepo(ctx);
}
