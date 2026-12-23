import type { DocumentRecord } from "@inkade/core";
import type { DraftSafetyController } from "@inkade/sdk";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { AppState } from "react-native";
import {
  getMobileDraftSafetyController,
  type MobileSafetyDraftPayload,
} from "../storage/draft-safety-store.ts";
import { resolveCrashDraftSnapshot, resolveMobileCrashDraftOwnerKey } from "./crash-drafts.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";

export interface PendingCrashDraftSnapshot {
  readonly docId: string;
  readonly baseVersion: number;
  readonly markdown: string;
}

function isSamePendingSnapshot(
  current: PendingCrashDraftSnapshot | null,
  expected: PendingCrashDraftSnapshot | null,
): boolean {
  if (current === null || expected === null) return current === expected;
  return (
    current.docId === expected.docId &&
    current.baseVersion === expected.baseVersion &&
    current.markdown === expected.markdown
  );
}

function toSafetyPayload(
  snapshot: {
    readonly docId: string;
    readonly baseVersion: number;
    readonly markdown: string;
    readonly updatedAt: number;
  },
  document: DocumentRecord | undefined,
  ownerKey: string | undefined,
): MobileSafetyDraftPayload {
  const isStandaloneLocal = snapshot.docId.startsWith("tmp_") && !document;
  const isLocalOrigin = snapshot.docId.startsWith("tmp_") || ownerKey?.startsWith("local::") === true;
  return {
    docId: snapshot.docId,
    baseVersion: isStandaloneLocal ? 0 : snapshot.baseVersion,
    markdown: snapshot.markdown,
    updatedAt: snapshot.updatedAt,
    ...(document?.title ? { title: document.title } : {}),
    ...(document?.spaceId ? { spaceId: document.spaceId } : {}),
    ...(ownerKey ? { ownerKey } : {}),
    origin: isLocalOrigin ? "local_standalone" : "server_replica_edit",
    derivedFromServerReplica: !isLocalOrigin,
    serverEntityId: isLocalOrigin ? null : snapshot.docId,
  };
}

/**
 * Coordinates debounced draft persistence and immediate background/inactive suspend flushes
 * through `@inkade/sdk`'s headless `DraftSafetyController`.
 */
export function useCrashDraftPersistence(
  document: DocumentRecord | undefined,
  isDirtyRef: React.RefObject<boolean>,
  latestDraftMarkdownRef: React.RefObject<string | null>,
  latestBaseVersionRef: React.RefObject<number>,
  canvasRef: React.RefObject<EditorCanvasWebViewHandle | null>,
  controllerOverride?: DraftSafetyController<MobileSafetyDraftPayload>,
) {
  const pendingRef = useRef<PendingCrashDraftSnapshot | null>(null);
  const controller = controllerOverride ?? getMobileDraftSafetyController();
  const documentId = document?.id;
  const documentRef = useRef(document);
  const documentMarkdownRef = useRef(document?.contentMarkdown ?? "");

  const markControllerDirtySafe = useCallback(
    (snapshot: PendingCrashDraftSnapshot & { readonly updatedAt: number }): void => {
      const currentDocument = documentRef.current;
      if (documentId !== undefined && currentDocument?.id !== documentId) return;
      const ownerKey = resolveMobileCrashDraftOwnerKey();
      if (!controllerOverride && !ownerKey) return;
      try {
        controller.markDirty({
          entityType: "document",
          entityId: snapshot.docId,
          ...(ownerKey ? { ownerKey } : {}),
          payload: toSafetyPayload(snapshot, currentDocument, ownerKey),
          immediate: false,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (!msg.includes("disposed")) {
          throw error;
        }
      }
    },
    [controller, controllerOverride, documentId],
  );

  const stageLatestSnapshotToController = useCallback((): void => {
    const currentDocument = documentRef.current;
    const pending = pendingRef.current;
    const snapshot = resolveCrashDraftSnapshot({
      documentId: currentDocument?.id ?? documentId ?? null,
      documentMarkdown: documentMarkdownRef.current,
      baseVersion: latestBaseVersionRef.current || currentDocument?.version || 1,
      latestDraftMarkdown: latestDraftMarkdownRef.current,
      pendingDraft: pending,
      isDirty: isDirtyRef.current,
      updatedAt: Date.now(),
    });
    if (!snapshot) return;
    markControllerDirtySafe(snapshot);
  }, [
    documentId,
    isDirtyRef,
    latestBaseVersionRef,
    latestDraftMarkdownRef,
    markControllerDirtySafe,
  ]);

  const stageLatestRef = useRef(stageLatestSnapshotToController);
  const controllerRef = useRef(controller);
  const controllerOverrideRef = useRef(controllerOverride);
  useLayoutEffect(() => {
    documentRef.current = document;
    documentMarkdownRef.current = document?.contentMarkdown ?? "";
    stageLatestRef.current = stageLatestSnapshotToController;
    controllerRef.current = controller;
    controllerOverrideRef.current = controllerOverride;
  }, [controller, controllerOverride, document, stageLatestSnapshotToController]);

  const flushOnSuspend = useCallback(
    async (reason: "app_background" | "app_inactive"): Promise<void> => {
      if (isDirtyRef.current && canvasRef.current) {
        try {
          await canvasRef.current.flushNow("crash_draft_background");
        } catch (error) {
          console.warn("[mobile-draft-safety] canvas flush on background failed", error);
        }
      }
      stageLatestSnapshotToController();
      const pendingAtFlushStart = pendingRef.current;
      const summary = await controller.handlePlatformSuspend(reason);
      if (summary.failed === 0 && isSamePendingSnapshot(pendingRef.current, pendingAtFlushStart)) {
        pendingRef.current = null;
      }
    },
    [canvasRef, controller, isDirtyRef, stageLatestSnapshotToController],
  );

  const scheduleCrashDraftSave = useCallback(
    (snapshot: PendingCrashDraftSnapshot): void => {
      pendingRef.current = snapshot;
      markControllerDirtySafe({ ...snapshot, updatedAt: Date.now() });
    },
    [markControllerDirtySafe],
  );

  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "background" || nextState === "inactive") {
        void flushOnSuspend(nextState === "background" ? "app_background" : "app_inactive");
      }
    });
    return () => {
      sub.remove();
    };
  }, [flushOnSuspend]);

  useEffect(() => {
    return () => {
      if (!controllerOverrideRef.current && !resolveMobileCrashDraftOwnerKey()) {
        pendingRef.current = null;
        return;
      }
      const pendingAtFlushStart = pendingRef.current;
      stageLatestRef.current();
      void controllerRef.current
        .flushNow("manual")
        .then((summary) => {
          if (summary.failed === 0 && isSamePendingSnapshot(pendingRef.current, pendingAtFlushStart)) {
            pendingRef.current = null;
          }
        })
        .catch((err) => {
          console.warn("[mobile-draft-safety] unmount draft flush failed", err);
        });
    };
  }, []);

  const cancelPendingCrashDraft = useCallback((): void => {
    const pending = pendingRef.current;
    const pendingDocId = pending?.docId ?? documentRef.current?.id;
    pendingRef.current = null;
    if (!pendingDocId) return;
    const ownerKey = resolveMobileCrashDraftOwnerKey();
    void controller
      .markClean("document", pendingDocId, ownerKey, { deletePersisted: false })
      .catch((error) => {
        console.warn("[mobile-draft-safety] failed marking draft clean", error);
      });
  }, [controller]);

  return { scheduleCrashDraftSave, cancelPendingCrashDraft };
}
