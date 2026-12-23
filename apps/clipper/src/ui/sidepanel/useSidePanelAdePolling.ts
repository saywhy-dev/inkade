import { ADE_THREAD_STATUSES, type DocumentId } from "@inkade/core";
import { useEffect, useRef, type MutableRefObject } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { saveAdeDraft } from "../../shared/storage/popup-draft.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { CORE_ENTITY_TYPES } from "@inkade/core/pure";

export function useSidePanelAdePolling(options: {
  readonly isConfigured: boolean;
  readonly isHandoffOpen: boolean;
  readonly serverUrl: string;
  readonly token: string;
  readonly docId: DocumentId | undefined;
  readonly currentUrl: string;
  readonly adePrompt: string;
}): MutableRefObject<{ readonly url: string; readonly prompt: string } | null> {
  const { isConfigured, isHandoffOpen, serverUrl, token, docId, currentUrl, adePrompt } = options;
  const patch = useSidePanelStore((s) => s.patch);
  const sectionTab = useSidePanelStore((s) => s.sectionTab);
  const hasPendingBindings = useSidePanelStore((s) =>
    Boolean(
      s.lookup?.threadBindings.some(
        (b) =>
          b.status === ADE_THREAD_STATUSES.byKey.Queued ||
          b.status === ADE_THREAD_STATUSES.byKey.Running ||
          b.status === ADE_THREAD_STATUSES.byKey.WaitingInput,
      ),
    ),
  );
  const latestAdeDraftRef = useRef<{ readonly url: string; readonly prompt: string } | null>(null);
  const pollingActive = isHandoffOpen || sectionTab === "ade";

  // Persist URL-scoped ADE draft with debounce + flush on unmount/pagehide.
  useEffect(() => {
    if (!currentUrl) {
      latestAdeDraftRef.current = null;
      return;
    }
    latestAdeDraftRef.current = { url: currentUrl, prompt: adePrompt };
    const timer = setTimeout(() => {
      void saveAdeDraft(currentUrl, adePrompt);
    }, 350);
    return () => clearTimeout(timer);
  }, [adePrompt, currentUrl]);

  useEffect(() => {
    const flushAde = () => {
      const latest = latestAdeDraftRef.current;
      if (latest?.url) {
        void saveAdeDraft(latest.url, latest.prompt);
      }
    };
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        flushAde();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", flushAde);
    }
    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", flushAde);
      }
      flushAde();
    };
  }, []);

  // Poll pending bindings every 4s using a disposed flag + in-flight mutex (threadBindings.list
  // does not accept an AbortSignal yet, so disposed/docId checks prevent stale state writes).
  useEffect(() => {
    if (!pollingActive || !isConfigured || !docId || !hasPendingBindings) return;

    let disposed = false;
    let inFlight = false;
    const timer = setInterval(() => {
      if (disposed || inFlight) return;
      inFlight = true;
      void (async () => {
        try {
          const client = createClipperSdkClient({ serverUrl, token });
          const latest = await client.threadBindings.list({
            targetType: CORE_ENTITY_TYPES.byKey.Document,
            targetId: docId,
          });
          if (disposed) return;
          const currentLookup = useSidePanelStore.getState().lookup;
          if (currentLookup && currentLookup.document?.id === docId) {
            patch({ lookup: { ...currentLookup, threadBindings: latest } });
          }
        } catch (err) {
          if (disposed) return;
          console.warn("[Inkade Clipper] Transient ADE binding poll failed:", err);
        } finally {
          inFlight = false;
        }
      })();
    }, 4000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [docId, hasPendingBindings, isConfigured, patch, pollingActive, serverUrl, token]);

  return latestAdeDraftRef;
}
