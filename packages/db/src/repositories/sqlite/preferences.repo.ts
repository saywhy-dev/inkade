import { and, eq } from "drizzle-orm";
import {
  cloneDefaultUserPreferences,
  mergeUserPreferences,
  parseUserPreferences,
  type UserPreferencesPatch,
  type UserPreferencesRecord,
} from "@inkade/core";
import { userPreferences } from "../../schema/sqlite.ts";
import type { PreferencesRepo } from "../ports/preferences.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";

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
      try {
        return {
          preferences: parseUserPreferences(JSON.parse(row.prefsJson) as unknown),
          updatedAt: row.updatedAt,
        };
      } catch {
        return { preferences: cloneDefaultUserPreferences(), updatedAt: row.updatedAt };
      }
    });
  }

  upsertUserPreferences(
    workspaceId: string,
    principalKey: string,
    patch: UserPreferencesPatch,
  ): Promise<UserPreferencesRecord> {
    return syncToPromise(() =>
      this.ctx.tx.runSyncAtomic(() => {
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
        let base = cloneDefaultUserPreferences();
        if (existing) {
          try {
            base = parseUserPreferences(JSON.parse(existing.prefsJson) as unknown);
          } catch {
            base = cloneDefaultUserPreferences();
          }
        }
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
        return { preferences: next, updatedAt: ts };
      }),
    );
  }
}
