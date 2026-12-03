import type { UserPreferencesPatch, UserPreferencesRecord } from "@inkade/core";

export interface PreferencesRepo {
  getUserPreferences(
    workspaceId: string,
    principalKey: string,
  ): Promise<UserPreferencesRecord>;
  upsertUserPreferences(
    workspaceId: string,
    principalKey: string,
    patch: UserPreferencesPatch,
  ): Promise<UserPreferencesRecord>;
}
