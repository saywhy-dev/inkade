/**
 * Test-only store reset. Lives outside the production module so no test API is exported
 * from the app bundle; importing this file from application code is a layering violation.
 */
import {
  createInitialPersistedPreferencesState,
  syncAppearanceSnapshotToDocument,
} from "./preferences/appearance-dom-sync.ts";
import { usePreferencesStore } from "./preferences-store.ts";

export function resetPreferencesStoreForTests(): void {
  const nextState = {
    ...createInitialPersistedPreferencesState(),
    previewUiSkinId: null,
    previewIconPackPreference: null,
    isSyncing: false,
    pendingServerPatch: null,
  };
  usePreferencesStore.setState(nextState);
  syncAppearanceSnapshotToDocument(nextState);
}
