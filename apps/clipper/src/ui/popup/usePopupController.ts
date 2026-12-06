import { useEventListener } from "usehooks-ts";
import { useFlushOfflineQueue } from "../shared/useFlushOfflineQueue.ts";
import { useClipperThemeAndStorageSync } from "../shared/useSettingsSync.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { usePopupActions } from "./usePopupActions.ts";
import { usePopupBootAndDraft } from "./usePopupBootAndDraft.ts";

export function usePopupController() {
  const settings = useClipperSettingsStore((s) => s.settings);
  const store = usePopupStore();
  useClipperThemeAndStorageSync();

  const boot = usePopupBootAndDraft();
  const actions = usePopupActions({
    userEditedFormRef: boot.userEditedFormRef,
    markUserEdited: boot.markUserEdited,
    discardDraft: boot.discardDraft,
    applyTemplatePreview: boot.applyTemplatePreview,
    extractFromTab: boot.extractFromTab,
  });
  const handleFlushOffline = useFlushOfflineQueue(store.patch);

  const isConfigured = Boolean(settings.serverUrl && settings.token);

  useEventListener("keydown", (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      if (!isConfigured || store.extraction.status !== "ready") return;
      event.preventDefault();
      if (store.activeMode === "highlight" && store.selection) {
        void actions.handleSyncHighlight();
      } else {
        void actions.handleClipPage(store.existingLookup?.found ? "update-body" : "create-new");
      }
    }
  });

  return {
    isConfigured,
    draftRestored: boot.draftRestored,
    markUserEdited: boot.markUserEdited,
    connectToServer: boot.connectToServer,
    extractFromTab: boot.extractFromTab,
    handleFlushOffline,
    ...actions,
  };
}
