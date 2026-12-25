import { asSpaceId, CORE_ENTITY_TYPES, SYNC_OP_NAMES, type DocumentKind, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces, useSyncConflicts } from "@inkade/client-runtime";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { useOptionalAuthRetryOnline } from "../../components/auth/AuthGateSupport.tsx";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import { removeLocalStorageKey } from "../../lib/storage.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { ConflictResolutionDialog } from "./ConflictResolutionDialog.tsx";
import { isOutlineConflict } from "./conflict-outline.ts";
import { useConflictDocumentIdentities } from "./conflict-document-identity.ts";
import { resolveSyncPillTrigger } from "./sync-overlay-focus.ts";
import { SyncStatusPill } from "./SyncStatusPill.tsx";
import {
  useWebSyncActions,
  useWebSyncSnapshot,
  type WebSyncActionsValue,
  type WebSyncSnapshotValue,
} from "./WebSyncProvider.tsx";

export interface ConnectedSyncStatusPillProps {
  readonly onOpenSyncSettings?: (() => void) | undefined;
  readonly onRetryConnection?: (() => void | Promise<void>) | undefined;
}

export function ConnectedSyncStatusPill({
  onOpenSyncSettings,
  onRetryConnection,
}: ConnectedSyncStatusPillProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const webSyncActions = useWebSyncActions();
  const webSyncSnapshot: WebSyncSnapshotValue | null = useWebSyncSnapshot();
  const retryAuthOnline = useOptionalAuthRetryOnline();

  const defaultRetryConnection = useCallback(async () => {
    await retryAuthOnline?.();
    const { phase } = sessionConnectivityStore.getState();
    if (phase === "reconnecting" || phase === "server_unreachable") {
      sessionConnectivityStore.setRealtimeState("connecting", 0);
    }
    if (webSyncActions && phase !== "offline_local") {
      if (webSyncActions.isLocalStorageDegraded) {
        await webSyncActions.retryStart();
      } else {
        await webSyncActions.triggerSyncNow();
      }
    }
  }, [retryAuthOnline, webSyncActions]);

  if (!webSyncActions || !webSyncSnapshot) return null;

  const runSafe = (action: () => Promise<void>): void => {
    void action().catch((err) => {
      inkadeNotifier.error(t("common.unknownError"), err);
    });
  };

  return (
    <SyncStatusPill
      degraded={webSyncSnapshot.snapshot.degradedState}
      onExportEscapeZip={() => runSafe(() => webSyncActions.exportEscapeZip())}
      onOpenConflicts={() => webSyncActions.setConflictDrawerOpen(true)}
      onOpenSyncSettings={onOpenSyncSettings}
      onRetryConnection={onRetryConnection ?? defaultRetryConnection}
      onRetryStart={() => runSafe(() => webSyncActions.retryStart())}
      onSyncNow={() => runSafe(() => webSyncActions.triggerSyncNow())}
      state={webSyncSnapshot.snapshot.syncState}
      suppressMenu={webSyncSnapshot.conflictDrawerOpen}
    />
  );
}

const DOC_EMERGENCY_DRAFT_PREFIX = "inkade:doc-emergency-draft:v1:";
const OUTLINE_EMERGENCY_OPS_PREFIX = "inkade:outline-emergency-ops:v1:";
const CONFLICTED_EMERGENCY_DRAFT_MARKER_PREFIX = "inkade:doc-emergency-conflict:v1:";

export const SYNC_CONFLICT_RESOLVED_EVENT = "inkade:sync-conflict-resolved";

export interface SyncConflictResolvedEventDetail {
  readonly entityId: string;
  readonly documentId?: string | undefined;
  readonly entityType: typeof CORE_ENTITY_TYPES.byKey.Document | typeof CORE_ENTITY_TYPES.byKey.OutlineNode;
  readonly action: "keep_local" | "accept_server" | "manual_merge";
  /**
   * Only populated for full-document prose conflicts (`entityType === "document"`).
   * Outline manual merges only resolve a single node body and must never overwrite
   * `DocumentRecord.contentMarkdown`.
   */
  readonly resolvedMarkdown?: string | undefined;
}

function clearEmergencyDraftsForEntity(entityId: string): void {
  if (typeof window === "undefined" || !entityId) return;
  const suffix = `:${entityId}`;
  const prefixes = [
    DOC_EMERGENCY_DRAFT_PREFIX,
    OUTLINE_EMERGENCY_OPS_PREFIX,
    CONFLICTED_EMERGENCY_DRAFT_MARKER_PREFIX,
  ];
  const keysToRemove: string[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (!key || !key.endsWith(suffix)) continue;
    if (prefixes.some((prefix) => key.startsWith(prefix))) {
      keysToRemove.push(key);
    }
  }
  for (const key of keysToRemove) {
    removeLocalStorageKey(key);
  }
}

function notifyConflictResolved(detail: SyncConflictResolvedEventDetail): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  window.dispatchEvent(new CustomEvent<SyncConflictResolvedEventDetail>(SYNC_CONFLICT_RESOLVED_EVENT, { detail }));
}

function resolveConflictTargetDocumentIds(
  conflicts: readonly OutboxMutationRecord[],
  mutationId: string,
): { readonly entityId: string | null; readonly documentId: string | null } {
  const target = conflicts.find((item) => item.mutationId === mutationId);
  const entityId = target?.conflictDetail?.entityId ?? null;
  const opDocId =
    target?.op && "documentId" in target.op && typeof target.op.documentId === "string"
      ? target.op.documentId
      : null;
  return { entityId, documentId: opDocId ?? entityId };
}

export interface ConflictActionMessages {
  readonly successTitle: string;
  readonly errorTitle: string;
}

/**
 * Wires the conflict drawer actions to the active sync runtime. Exported so the duplicate-as-new
 * failure path (conflict + draft preserved, no success toast) stays directly testable.
 */
export function useConflictResolutionHandlers(
  webSync: WebSyncActionsValue | null,
  conflicts: readonly OutboxMutationRecord[],
  defaultSpaceId: SpaceId,
) {
  const { t } = useInkadeTranslation();
  const [busyMutationId, setBusyMutationId] = useState<string | null>(null);

  const runConflictAction = useCallback(
    async (
      mutationId: string,
      action: (ctx: WebSyncActionsValue) => Promise<void>,
      messages: ConflictActionMessages,
      onSuccess?: (ctx: WebSyncActionsValue) => void,
    ) => {
      if (!webSync) return;
      setBusyMutationId(mutationId);
      try {
        await action(webSync);
        onSuccess?.(webSync);
        inkadeNotifier.success(messages.successTitle);
      } catch (err) {
        // Never report success and never close the drawer here: the conflict record is still the
        // durable owner of the draft, so the user can retry, keep local, or export.
        inkadeNotifier.error(messages.errorTitle, err);
      } finally {
        setBusyMutationId(null);
      }
    },
    [webSync],
  );

  const finalizeResolvedConflict = useCallback(
    (
      mutationId: string,
      actionKind: SyncConflictResolvedEventDetail["action"],
      mergedMarkdown?: string,
    ) => {
      const target = conflicts.find((item) => item.mutationId === mutationId);
      const { entityId, documentId } = resolveConflictTargetDocumentIds(conflicts, mutationId);
      const isOutline =
        target?.op.op === SYNC_OP_NAMES.byKey.OutlineBatch ||
        Boolean(target?.conflictDetail?.outline);
      const entityType: SyncConflictResolvedEventDetail["entityType"] = isOutline
        ? CORE_ENTITY_TYPES.byKey.OutlineNode
        : CORE_ENTITY_TYPES.byKey.Document;
      let resolvedMarkdown: string | undefined;
      if (!isOutline) {
        if (actionKind === "manual_merge") {
          resolvedMarkdown = mergedMarkdown;
        } else if (actionKind === "accept_server") {
          resolvedMarkdown = target?.conflictDetail?.serverContentMarkdown;
        } else if (actionKind === "keep_local") {
          resolvedMarkdown = target?.conflictDetail?.localContentMarkdown;
        }
      }
      if (entityId) clearEmergencyDraftsForEntity(entityId);
      if (documentId && documentId !== entityId) clearEmergencyDraftsForEntity(documentId);
      if (entityId || documentId) {
        notifyConflictResolved({
          entityId: entityId ?? documentId ?? "",
          ...(documentId ? { documentId } : {}),
          entityType,
          action: actionKind,
          ...(resolvedMarkdown !== undefined ? { resolvedMarkdown } : {}),
        });
      }
    },
    [conflicts],
  );

  const handleKeepLocal = useCallback(
    (mutationId: string) =>
      runConflictAction(
        mutationId,
        (ctx) => ctx.runtime.engine.resolveConflictKeepLocal(mutationId),
        { successTitle: t("document.saved"), errorTitle: t("common.unknownError") },
        () => finalizeResolvedConflict(mutationId, "keep_local"),
      ),
    [finalizeResolvedConflict, runConflictAction, t],
  );
  const handleAcceptServer = useCallback(
    (mutationId: string) =>
      runConflictAction(
        mutationId,
        (ctx) => ctx.runtime.engine.resolveConflictAcceptServer(mutationId),
        { successTitle: t("document.saved"), errorTitle: t("common.unknownError") },
        () => finalizeResolvedConflict(mutationId, "accept_server"),
      ),
    [finalizeResolvedConflict, runConflictAction, t],
  );
  const handleManualMerge = useCallback(
    (mutationId: string, mergedMarkdown: string) =>
      runConflictAction(
        mutationId,
        (ctx) => ctx.runtime.engine.resolveConflictManualMerge(mutationId, mergedMarkdown),
        { successTitle: t("document.saved"), errorTitle: t("common.unknownError") },
        () => finalizeResolvedConflict(mutationId, "manual_merge", mergedMarkdown),
      ),
    [finalizeResolvedConflict, runConflictAction, t],
  );
  const handleDuplicateAsNew = useCallback(
    (mutationId: string) =>
      runConflictAction(
        mutationId,
        async (ctx) => {
          const target = conflicts.find((item) => item.mutationId === mutationId);
          const entityId = target?.conflictDetail?.entityId;
          const existing = entityId
            ? await ctx.runtime.replicaStore.getEntity<{
                readonly spaceId?: SpaceId;
                readonly title?: string;
                readonly kind?: DocumentKind;
              }>("document", entityId)
            : null;
          if (
            isOutlineConflict(
              target?.op.op,
              Boolean(target?.conflictDetail?.outline),
              existing?.data?.kind,
            )
          ) {
            throw new Error("Duplicate-as-new is not supported for outline conflicts");
          }
          await ctx.runtime.engine.resolveConflictDuplicateAsNew(mutationId, {
            spaceId: existing?.data?.spaceId ?? existing?.spaceId ?? defaultSpaceId,
            title: `${existing?.data?.title ?? entityId ?? t("common.untitled")} — ${t("sync.conflictYourDraft")}`,
            kind: existing?.data?.kind ?? "article",
          });
        },
        {
          successTitle: t("sync.conflictDuplicateSaved"),
          errorTitle: t("sync.conflictDuplicateFailed"),
        },
      ),
    [conflicts, defaultSpaceId, runConflictAction, t],
  );

  return {
    busyMutationId,
    handleKeepLocal,
    handleAcceptServer,
    handleManualMerge,
    handleDuplicateAsNew,
  };
}

export interface WorkspaceSyncBannerActions {
  readonly exportEscapeZip: () => Promise<void>;
  readonly applyPwaUpdateSafely: () => Promise<void>;
  readonly dismissPwaUpdate: () => void;
  readonly dismissSafariItp: () => void;
  readonly migrateFromPreviousNamespace: () => Promise<void>;
  readonly ignoreDomainMigration: () => void;
  readonly resumeAfterRelogin: () => Promise<void>;
  readonly retryStart: () => Promise<void>;
  readonly isDegraded: boolean;
  readonly triggerSyncNow: () => Promise<void>;
}

/**
 * Exposes sync recovery/advisory actions wired to the active `WebSyncProvider` for
 * `<GlobalStatusBannerHost />`, keeping top-bar banner rendering strictly single-channel.
 */
export function useWorkspaceSyncBannerActions(): WorkspaceSyncBannerActions | null {
  const webSync = useWebSyncActions();
  return useMemo<WorkspaceSyncBannerActions | null>(() => {
    if (!webSync) return null;
    return {
      exportEscapeZip: () => webSync.exportEscapeZip(),
      applyPwaUpdateSafely: () => webSync.applyPwaUpdateSafely(),
      dismissPwaUpdate: () => sessionConnectivityStore.setPwaUpdate({ dismissed: true }),
      dismissSafariItp: () => webSync.dismissSafariItp(),
      migrateFromPreviousNamespace: async () => {
        await webSync.runtime.migrateFromPreviousNamespace();
      },
      ignoreDomainMigration: () => {
        const current = sessionConnectivityStore.getState().domainMigration;
        if (current) sessionConnectivityStore.setDomainMigration({ ...current, ignored: true });
      },
      resumeAfterRelogin: () => webSync.runtime.resumeAfterRelogin(),
      retryStart: () => webSync.retryStart(),
      isDegraded: webSync.isLocalStorageDegraded,
      triggerSyncNow: () => webSync.triggerSyncNow(),
    };
  }, [webSync]);
}

export interface WorkspaceSyncOverlaysProps {
  readonly onOpenRelogin?: (() => void) | undefined;
  readonly onOpenSyncSettings?: (() => void) | undefined;
}

export function WorkspaceSyncOverlays(
  _props: WorkspaceSyncOverlaysProps = {},
): React.ReactElement | null {
  const webSyncActions = useWebSyncActions();
  const webSyncSnapshot = useWebSyncSnapshot();
  const { conflicts } = useSyncConflicts();
  const spacesQuery = useInkadeSpaces();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const documentIdentities = useConflictDocumentIdentities(
    webSyncActions?.runtime.replicaStore ?? null,
    conflicts,
    spaces,
  );

  const defaultSpaceId = useMemo<SpaceId>(
    () => spaces[0]?.id ?? asSpaceId("spc_default"),
    [spaces],
  );

  const conflictHandlers = useConflictResolutionHandlers(webSyncActions, conflicts, defaultSpaceId);
  if (!webSyncActions || !webSyncSnapshot) return null;

  return (
    <ConflictResolutionDialog
      busyMutationId={conflictHandlers.busyMutationId}
      conflicts={conflicts}
      documentIdentities={documentIdentities}
      focusedMutationId={webSyncSnapshot.focusedConflictMutationId}
      onAcceptServer={conflictHandlers.handleAcceptServer}
      onDuplicateAsNew={conflictHandlers.handleDuplicateAsNew}
      onKeepLocal={conflictHandlers.handleKeepLocal}
      onManualMerge={conflictHandlers.handleManualMerge}
      onOpenChange={webSyncActions.setConflictDrawerOpen}
      open={webSyncSnapshot.conflictDrawerOpen}
      resolveReturnFocus={resolveSyncPillTrigger}
    />
  );
}
