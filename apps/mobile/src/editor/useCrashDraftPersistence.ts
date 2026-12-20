import { AUDIT_PRINCIPAL_KINDS, normalizeBaseUrl, type DocumentRecord } from "@inkade/core";
import type { DraftSafetyController } from "@inkade/sdk";
import type React from "react";
import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";
import {
  getMobileDraftSafetyController,
  type MobileSafetyDraftPayload,
} from "../storage/draft-safety-store.ts";
import { useAppStore } from "../store/app-store.ts";
import { resolveCrashDraftSnapshot } from "./crash-drafts.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";

export interface PendingCrashDraftSnapshot {
  readonly docId: string;
  readonly baseVersion: number;
  readonly markdown: string;
}

function resolveCurrentOwnerKey(): string | undefined {
  const conn = useAppStore.getState().connection;
  if (conn.status !== "connected") return undefined;
  const endpoint = normalizeBaseUrl(conn.baseUrl);
  const accountId =
    conn.whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
      ? `user:${conn.whoami.userId ?? ""}`
      : `token:${conn.whoami.tokenId ?? ""}`;
  return `${endpoint}::${accountId}`;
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
  return {
    docId: snapshot.docId,
    baseVersion: isStandaloneLocal ? 0 : snapshot.baseVersion,
    markdown: snapshot.markdown,
    updatedAt: snapshot.updatedAt,
    ...(document?.title ? { title: document.title } : {}),
    ...(document?.spaceId ? { spaceId: document.spaceId } : {}),
    ...(ownerKey ? { ownerKey } : {}),
    origin: isStandaloneLocal ? "local_standalone" : "server_replica_edit",
    derivedFromServerReplica: !isStandaloneLocal,
    serverEntityId: isStandaloneLocal ? null : snapshot.docId,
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

  const markControllerDirtySafe = useCallback(
    (snapshot: PendingCrashDraftSnapshot & { readonly updatedAt: number }): void => {
      const ownerKey = resolveCurrentOwnerKey();
      if (!controllerOverride && !ownerKey) return;
      try {
        controller.markDirty({
          entityType: "document",
          entityId: snapshot.docId,
          ...(ownerKey ? { ownerKey } : {}),
          payload: toSafetyPayload(snapshot, document, ownerKey),
          immediate: false,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (!msg.includes("disposed")) {
          throw error;
        }
      }
    },
    [controller, controllerOverride, document],
  );

  const stageLatestSnapshotToController = useCallback((): void => {
    const pending = pendingRef.current;
    const snapshot = resolveCrashDraftSnapshot({
      documentId: document?.id ?? null,
      documentMarkdown: document?.contentMarkdown ?? "",
      baseVersion: latestBaseVersionRef.current || document?.version || 1,
      latestDraftMarkdown: latestDraftMarkdownRef.current,
      pendingDraft: pending,
      isDirty: isDirtyRef.current,
      updatedAt: Date.now(),
    });
    if (!snapshot) return;
    markControllerDirtySafe(snapshot);
  }, [document, isDirtyRef, latestBaseVersionRef, latestDraftMarkdownRef, markControllerDirtySafe]);

  const flushOnSuspend = useCallback(
    async (reason: "app_background" | "app_inactive"): Promise<void> => {
      stageLatestSnapshotToController();
      const summary = await controller.handlePlatformSuspend(reason);
      if (summary.failed === 0) {
        pendingRef.current = null;
      }
      if (isDirtyRef.current && canvasRef.current) {
        try {
          await canvasRef.current.flushNow("crash_draft_background");
        } catch (error) {
          console.warn("[mobile-draft-safety] canvas flush on background failed", error);
        }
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
      if (!controllerOverride && !resolveCurrentOwnerKey()) {
        pendingRef.current = null;
        return;
      }
      stageLatestSnapshotToController();
      void controller
        .flushNow("manual")
        .then((summary) => {
          if (summary.failed === 0) {
            pendingRef.current = null;
          }
        })
        .catch((err) => {
          console.warn("[mobile-draft-safety] unmount draft flush failed", err);
        });
    };
  }, [controller, controllerOverride, flushOnSuspend, stageLatestSnapshotToController]);

  const cancelPendingCrashDraft = useCallback((): void => {
    const pendingDocId = pendingRef.current?.docId ?? document?.id;
    pendingRef.current = null;
    if (!pendingDocId) return;
    const ownerKey = resolveCurrentOwnerKey();
    void controller
      .markClean("document", pendingDocId, ownerKey, { deletePersisted: false })
      .catch((error) => {
        console.warn("[mobile-draft-safety] failed marking draft clean", error);
      });
  }, [controller, document?.id]);

  return { scheduleCrashDraftSave, cancelPendingCrashDraft };
}
