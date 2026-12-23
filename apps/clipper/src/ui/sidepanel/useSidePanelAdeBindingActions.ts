import type { ThreadBindingId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useState, type MutableRefObject } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import {
  buildHandoffContextText,
  readLiveContextKey,
  readLiveScopeKey,
} from "./sidepanel-ade-helpers.ts";

export function useSidePanelAdeBindingActions(options: {
  readonly isConfigured: boolean;
  readonly adeIncludeFullPage: boolean;
  readonly activeContextKeyRef?: MutableRefObject<string> | undefined;
  readonly activeScopeKeyRef?: MutableRefObject<string> | undefined;
}) {
  const { isConfigured, adeIncludeFullPage, activeContextKeyRef, activeScopeKeyRef } = options;
  const { t } = useInkadeTranslation();
  const patch = useSidePanelStore((s) => s.patch);
  const [cancelingBindingId, setCancelingBindingId] = useState<ThreadBindingId | null>(null);

  const handleCopyHandoffContext = useCallback(async () => {
    const state = useSidePanelStore.getState();
    const targetUrl = state.extracted?.url || state.activeTab?.url || "";
    const targetTitle = state.extracted?.title || state.activeTab?.title || targetUrl;
    const promptText = state.adePrompt.trim() || t("clipper.adePresetSummarize");
    const text = buildHandoffContextText({
      prompt: promptText,
      url: targetUrl,
      title: targetTitle,
      quote: state.adeIncludeSelection ? state.selection?.quote : undefined,
      includeFullPage: adeIncludeFullPage,
      fullPageMarkdown: state.extracted?.markdown,
    });
    try {
      await navigator.clipboard.writeText(text);
      patch({ status: statusSuccess(t("clipper.sidePanelContextCopiedToast")) });
    } catch (err) {
      patch({
        status: statusError(
          formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t }),
        ),
      });
    }
  }, [adeIncludeFullPage, patch, t]);

  const handleCancelBinding = useCallback(
    async (bindingId: ThreadBindingId) => {
      if (!isConfigured || cancelingBindingId) return;
      const startedState = useSidePanelStore.getState();
      const startedSettings = useClipperSettingsStore.getState().settings;
      const startedContextKey = readLiveContextKey(activeContextKeyRef, startedState);
      const startedScopeKey = readLiveScopeKey(
        activeScopeKeyRef,
        startedSettings.serverUrl,
        startedSettings.token,
      );
      const isSameContext = () => {
        const curState = useSidePanelStore.getState();
        const curSettings = useClipperSettingsStore.getState().settings;
        return (
          readLiveContextKey(activeContextKeyRef, curState) === startedContextKey &&
          readLiveScopeKey(activeScopeKeyRef, curSettings.serverUrl, curSettings.token) ===
            startedScopeKey
        );
      };
      setCancelingBindingId(bindingId);
      try {
        const client = createClipperSdkClient({
          serverUrl: startedSettings.serverUrl,
          token: startedSettings.token,
        });
        const updated = await client.threadBindings.cancel(bindingId);
        if (!isSameContext()) return;
        const currentLookup = useSidePanelStore.getState().lookup;
        if (currentLookup) {
          patch({
            lookup: {
              ...currentLookup,
              threadBindings: currentLookup.threadBindings.map((b) =>
                b.id === updated.id ? updated : b,
              ),
            },
            status: statusSuccess(t("clipper.sidePanelBindingStoppedToast")),
          });
        }
      } catch (err) {
        if (!isSameContext()) return;
        patch({
          status: statusError(
            formatLocalizedClipperError(err, {
              fallback: t("common.unknownError"),
              isWriteOperation: true,
              t,
            }),
          ),
        });
      } finally {
        setCancelingBindingId((prev) => (prev === bindingId ? null : prev));
      }
    },
    [activeContextKeyRef, activeScopeKeyRef, cancelingBindingId, isConfigured, patch, t],
  );

  return { cancelingBindingId, handleCopyHandoffContext, handleCancelBinding };
}
