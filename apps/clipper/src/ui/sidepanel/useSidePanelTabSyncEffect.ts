import type { ExtractedHighlightAnchor } from "@inkade/clipper-core/utils";
import { useEffect, type MutableRefObject } from "react";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { loadClipperSettings } from "../../shared/storage/settings.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { getWebExt } from "../../shared/webext.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { normalizeSidePanelUrl } from "./sidepanel-draft-isolation.ts";

export function useSidePanelTabSyncEffect(options: {
  readonly activeTabIdRef: MutableRefObject<number | null>;
  readonly activeTabUrlRef: MutableRefObject<string>;
  readonly refreshContext: (
    overrideSettings?: ClipperSettings,
    opts?: { readonly lookupOnly?: boolean; readonly preferredTabId?: number | null },
  ) => Promise<void>;
}) {
  const { activeTabIdRef, activeTabUrlRef, refreshContext } = options;
  const patch = useSidePanelStore((s) => s.patch);

  useEffect(() => {
    void (async () => {
      const cfg = await loadClipperSettings();
      patch({
        adeKind: cfg.defaultAdeKind,
        appendToDaily: cfg.defaultAppendToDaily,
        adeAppendDaily: cfg.defaultAppendToDaily,
        spaceId: cfg.defaultSpaceId,
        selectionHighlightColor: cfg.highlightColor,
      });
      await refreshContext(cfg);
    })();

    const ext = getWebExt();
    const onActivated = (info: { readonly tabId: number }) => {
      if (activeTabIdRef.current !== null && info.tabId === activeTabIdRef.current) return;
      void refreshContext(undefined, { preferredTabId: info.tabId });
    };
    const onUpdated = (
      tabId: number,
      changeInfo: { readonly status?: string; readonly url?: string },
    ) => {
      if (activeTabIdRef.current !== null && tabId !== activeTabIdRef.current) return;
      if (changeInfo.url || changeInfo.status === "complete") {
        void refreshContext(undefined, {
          preferredTabId: tabId,
          lookupOnly: !changeInfo.url && changeInfo.status === "complete",
        });
      }
    };
    const onRuntimeMessage = (message: unknown) => {
      if (!message || typeof message !== "object") return false;
      const msg = message as {
        readonly type?: string;
        readonly tabId?: number;
        readonly url?: string;
        readonly selection?: ExtractedHighlightAnchor | null;
      };
      if (msg.type === CLIPPER_MESSAGES.clipperStateChanged) {
        let matchesTab = false;
        if (msg.tabId !== undefined) matchesTab = msg.tabId === activeTabIdRef.current;
        else if (msg.url) {
          matchesTab =
            normalizeSidePanelUrl(msg.url) === normalizeSidePanelUrl(activeTabUrlRef.current);
        }
        if (matchesTab) {
          void refreshContext(undefined, {
            preferredTabId: activeTabIdRef.current,
            lookupOnly: true,
          });
        }
      } else if (msg.type === CLIPPER_MESSAGES.selectionChanged) {
        const matchesSelectionTab =
          msg.tabId !== undefined
            ? msg.tabId === activeTabIdRef.current
            : activeTabIdRef.current === null;
        if (matchesSelectionTab) patch({ selection: msg.selection ?? null });
      }
      return false;
    };

    ext?.tabs?.onActivated?.addListener(onActivated);
    ext?.tabs?.onUpdated?.addListener(onUpdated);
    ext?.runtime?.onMessage?.addListener(onRuntimeMessage);

    return () => {
      ext?.tabs?.onActivated?.removeListener?.(onActivated);
      ext?.tabs?.onUpdated?.removeListener?.(onUpdated);
      ext?.runtime?.onMessage?.removeListener?.(onRuntimeMessage);
    };
  }, [activeTabIdRef, activeTabUrlRef, patch, refreshContext]);
}
