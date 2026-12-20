import { useInkadeTranslation } from "@inkade/i18n";
import type {
  BlockedMutationDetail,
  DeadLetterRecord,
  DiscardDependentAction,
  DiscardMutationPreview,
} from "@inkade/sync-engine";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useState } from "react";
import { formatErrorMessage } from "../lib/errors.ts";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { formatSyncDeadLetterAsMarkdown } from "../storage/sync-sqlite-store.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  discardMobileBlockedMutation,
  discardMobileDeadLetterMutation,
  exportMobileDeadLetterPayload,
  getActiveMobileSyncStores,
  listMobileBlockedMutationDetails,
  previewMobileBlockedDiscard,
  previewMobileDeadLetterDiscard,
  retryMobileBlockedMutation,
  retryMobileDeadLetterMutation,
} from "./client.ts";

export interface DeadLetterDiscardPreviewState {
  readonly kind: "dead_letter" | "blocked_mutation";
  readonly mutationId: string;
  readonly preview: DiscardMutationPreview;
  readonly dependentAction: DiscardDependentAction;
  readonly stale: boolean;
  readonly submitting: boolean;
  readonly errorMessage: string | null;
}

export interface ExportedMobileDeadLetterState {
  readonly mutationId: string;
  readonly json: string;
}

function formatDeadLetterError(
  error: unknown,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "PROTOCOL_MISMATCH_BLOCKED"
  ) {
    return t("mobile.offline.protocolBlockedNotice");
  }
  return formatErrorMessage(error, t);
}

function readDiscardPreviewStaleFromError(error: unknown): {
  readonly isStale: boolean;
  readonly latestPreview: DiscardMutationPreview | null;
} {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    (error as { readonly code?: unknown }).code !== "DISCARD_PREVIEW_STALE"
  ) {
    return { isStale: false, latestPreview: null };
  }
  const details = (error as { readonly details?: { readonly latestPreview?: unknown } }).details;
  const candidate = details?.latestPreview;
  if (
    typeof candidate === "object" &&
    candidate !== null &&
    "affectedMutationIds" in candidate &&
    "targetMutationId" in candidate
  ) {
    return { isStale: true, latestPreview: candidate as DiscardMutationPreview };
  }
  return { isStale: true, latestPreview: null };
}

function previewForKind(
  kind: DeadLetterDiscardPreviewState["kind"],
  mutationId: string,
): Promise<DiscardMutationPreview | null> {
  return kind === "blocked_mutation"
    ? previewMobileBlockedDiscard(mutationId)
    : previewMobileDeadLetterDiscard(mutationId);
}

function discardForKind(
  kind: DeadLetterDiscardPreviewState["kind"],
  mutationId: string,
  options: {
    readonly dependentAction: DiscardDependentAction;
    readonly expectedAffectedIds: readonly string[];
  },
): Promise<boolean> {
  return kind === "blocked_mutation"
    ? discardMobileBlockedMutation(mutationId, options)
    : discardMobileDeadLetterMutation(mutationId, options);
}

export function useDeadLetterController(
  pendingMutationCount: number,
  deadLetterMutationCount: number,
  blockedMutationCount = 0,
  refreshKey?: string | number | null,
) {
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const [items, setItems] = useState<readonly DeadLetterRecord[]>([]);
  const [blockedItems, setBlockedItems] = useState<readonly BlockedMutationDetail[]>([]);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [discardPreview, setDiscardPreview] = useState<DeadLetterDiscardPreviewState | null>(null);
  const [exportedPayload, setExportedPayload] = useState<ExportedMobileDeadLetterState | null>(null);

  const markBusy = useCallback((id: string) => {
    setBusyIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const clearBusy = useCallback((id: string) => {
    setBusyIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const load = useCallback(async () => {
    try {
      const stores = await getActiveMobileSyncStores();
      const next = await stores.outboxStore.listDeadLetters();
      setItems(next);
    } catch (error) {
      console.warn("[mobile-dead-letter] failed loading dead-letter queue", error);
      setItems([]);
    }
    try {
      const nextBlocked = await listMobileBlockedMutationDetails();
      setBlockedItems(nextBlocked);
    } catch (error) {
      console.warn("[mobile-dead-letter] failed loading blocked mutations", error);
      setBlockedItems([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [blockedMutationCount, deadLetterMutationCount, pendingMutationCount, refreshKey, load]);

  const retry = async (id: string): Promise<void> => {
    markBusy(id);
    try {
      const ok = await retryMobileDeadLetterMutation(id);
      await load();
      if (ok) showToast({ message: t("mobile.offline.retriedToast"), tone: "success" });
    } catch (error) {
      showToast({ message: formatDeadLetterError(error, t), tone: "error" });
    } finally {
      clearBusy(id);
    }
  };

  const retryBlocked = async (id: string): Promise<void> => {
    markBusy(id);
    try {
      const ok = await retryMobileBlockedMutation(id);
      await load();
      if (ok) showToast({ message: t("mobile.offline.blockedRetriedToast"), tone: "success" });
    } catch (error) {
      showToast({ message: formatDeadLetterError(error, t), tone: "error" });
    } finally {
      clearBusy(id);
    }
  };

  const copyMarkdown = async (item: DeadLetterRecord): Promise<void> => {
    try {
      await Clipboard.setStringAsync(formatSyncDeadLetterAsMarkdown(item));
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("common.copied"), tone: "success" });
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };

  const exportPayload = async (id: string): Promise<void> => {
    markBusy(id);
    try {
      const payload = await exportMobileDeadLetterPayload(id);
      if (!payload) {
        await load();
        return;
      }
      const json = JSON.stringify(payload, null, 2);
      setExportedPayload({ mutationId: id, json });
      await Clipboard.setStringAsync(json);
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("mobile.offline.exportedJsonToast"), tone: "success" });
    } catch (error) {
      showToast({ message: formatDeadLetterError(error, t), tone: "error" });
    } finally {
      clearBusy(id);
    }
  };

  const clearExportedPayload = useCallback((): void => {
    setExportedPayload(null);
  }, []);

  const handleStaleDiscardError = async (
    kind: DeadLetterDiscardPreviewState["kind"],
    mutationId: string,
    preferredAction: DiscardDependentAction,
    error: unknown,
  ): Promise<boolean> => {
    const staleInfo = readDiscardPreviewStaleFromError(error);
    if (!staleInfo.isStale) return false;
    let latestPreview = staleInfo.latestPreview;
    if (!latestPreview) {
      try {
        latestPreview = await previewForKind(kind, mutationId);
      } catch (refreshError) {
        const msg = formatDeadLetterError(refreshError, t);
        setDiscardPreview((prev) =>
          prev && prev.mutationId === mutationId
            ? { ...prev, submitting: false, stale: true, errorMessage: msg }
            : prev,
        );
        showToast({ message: msg, tone: "error" });
        return true;
      }
    }
    if (!latestPreview) {
      setDiscardPreview(null);
      await load();
      return true;
    }
    setDiscardPreview({
      kind,
      mutationId,
      preview: latestPreview,
      dependentAction: latestPreview.isAtomicGroup ? "drop" : preferredAction,
      stale: true,
      submitting: false,
      errorMessage: null,
    });
    return true;
  };

  const requestDiscardByKind = async (
    kind: DeadLetterDiscardPreviewState["kind"],
    id: string,
  ): Promise<void> => {
    markBusy(id);
    try {
      const preview = await previewForKind(kind, id);
      if (!preview) {
        await load();
        return;
      }
      if (kind === "blocked_mutation" || preview.hasDependents) {
        setDiscardPreview({
          kind,
          mutationId: id,
          preview,
          dependentAction: "drop",
          stale: false,
          submitting: false,
          errorMessage: null,
        });
        return;
      }
      const removed = await discardForKind(kind, id, {
        dependentAction: "drop",
        expectedAffectedIds: preview.affectedMutationIds,
      });
      await load();
      if (removed) {
        showToast({ message: t("mobile.offline.discardedToast"), tone: "success" });
      }
    } catch (error) {
      if (await handleStaleDiscardError(kind, id, "drop", error)) return;
      showToast({ message: formatDeadLetterError(error, t), tone: "error" });
    } finally {
      clearBusy(id);
    }
  };

  const requestDiscard = (id: string): Promise<void> => requestDiscardByKind("dead_letter", id);
  const requestDiscardBlocked = (id: string): Promise<void> =>
    requestDiscardByKind("blocked_mutation", id);

  const setDiscardDependentAction = useCallback((action: DiscardDependentAction): void => {
    setDiscardPreview((prev) => {
      if (!prev || prev.preview.isAtomicGroup) return prev;
      return { ...prev, dependentAction: action };
    });
  }, []);

  const closeDiscardPreview = useCallback((): void => {
    setDiscardPreview((prev) => (prev?.submitting ? prev : null));
  }, []);

  const confirmDiscard = async (): Promise<void> => {
    if (!discardPreview || discardPreview.submitting) return;
    const { kind, mutationId, preview, dependentAction } = discardPreview;
    const effectiveAction: DiscardDependentAction = preview.isAtomicGroup
      ? "drop"
      : dependentAction;
    markBusy(mutationId);
    setDiscardPreview((prev) =>
      prev ? { ...prev, submitting: true, errorMessage: null } : null,
    );
    try {
      const removed = await discardForKind(kind, mutationId, {
        dependentAction: effectiveAction,
        expectedAffectedIds: preview.affectedMutationIds,
      });
      setDiscardPreview(null);
      await load();
      if (removed) {
        const msgKey =
          kind === "blocked_mutation"
            ? "mobile.offline.blockedDiscardedToast"
            : "mobile.offline.discardedToast";
        showToast({ message: t(msgKey), tone: "success" });
      }
    } catch (error) {
      if (await handleStaleDiscardError(kind, mutationId, effectiveAction, error)) return;
      const msg = formatDeadLetterError(error, t);
      setDiscardPreview((prev) =>
        prev ? { ...prev, submitting: false, errorMessage: msg } : null,
      );
      showToast({ message: msg, tone: "error" });
    } finally {
      clearBusy(mutationId);
    }
  };

  return {
    items,
    blockedItems,
    busyIds,
    discardPreview,
    exportedPayload,
    retry,
    retryBlocked,
    copyMarkdown,
    exportPayload,
    clearExportedPayload,
    requestDiscard,
    requestDiscardBlocked,
    setDiscardDependentAction,
    closeDiscardPreview,
    confirmDiscard,
  };
}
