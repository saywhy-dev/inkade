import type {
  UserPreferencesPatch,
  UserPreferencesRecord,
  WorkspaceId,
} from "@inkade/core";

export interface PreferencesRepo {
  getUserPreferences(
    workspaceId: WorkspaceId,
    principalKey: string,
  ): Promise<UserPreferencesRecord>;
  upsertUserPreferences(
    workspaceId: WorkspaceId,
    principalKey: string,
    patch: UserPreferencesPatch,
  ): Promise<UserPreferencesRecord>;
}
