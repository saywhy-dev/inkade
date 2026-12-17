import { asSpaceId, type DocumentKind, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces, useSyncConflicts } from "@inkade/sdk/react";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { ConflictResolutionDialog } from "./ConflictResolutionDialog.tsx";
import { isOutlineConflict } from "./conflict-outline.ts";
import { useConflictDocumentIdentities } from "./conflict-document-identity.ts";
import { resolveSyncPillTrigger } from "./sync-overlay-focus.ts";
import { SyncStatusPill } from "./SyncStatusPill.tsx";
import { useOptionalWebSyncContext, type WebSyncContextValue } from "./WebSyncProvider.tsx";

export interface ConnectedSyncStatusPillProps {
  readonly onOpenSyncSettings?: (() => void) | undefined;
}

export function ConnectedSyncStatusPill({
  onOpenSyncSettings,
}: ConnectedSyncStatusPillProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const webSync = useOptionalWebSyncContext();
  if (!webSync) return null;

  const runSafe = (action: () => Promise<void>): void => {
    void action().catch((err) => {
      inkadeNotifier.error(t("common.unknownError"), err);
    });
  };

  return (
    <SyncStatusPill
      degraded={webSync.snapshot.degradedState}
      onExportEscapeZip={() => runSafe(() => webSync.exportEscapeZip())}
      onOpenConflicts={() => webSync.setConflictDrawerOpen(true)}
      onOpenSyncSettings={onOpenSyncSettings}
      onRetryStart={() => runSafe(() => webSync.retryStart())}
      onSyncNow={() => runSafe(() => webSync.triggerSyncNow())}
      state={webSync.snapshot.syncState}
      suppressMenu={webSync.conflictDrawerOpen}
    />
  );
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
  webSync: WebSyncContextValue | null,
  conflicts: readonly OutboxMutationRecord[],
  defaultSpaceId: SpaceId,
) {
  const { t } = useInkadeTranslation();
  const [busyMutationId, setBusyMutationId] = useState<string | null>(null);

  const runConflictAction = useCallback(
    async (
      mutationId: string,
      action: (ctx: WebSyncContextValue) => Promise<void>,
      messages: ConflictActionMessages,
    ) => {
      if (!webSync) return;
      setBusyMutationId(mutationId);
      try {
        await action(webSync);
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

  const handleKeepLocal = useCallback(
    (mutationId: string) =>
      runConflictAction(
        mutationId,
        (ctx) => ctx.runtime.engine.resolveConflictKeepLocal(mutationId),
        { successTitle: t("document.saved"), errorTitle: t("common.unknownError") },
      ),
    [runConflictAction, t],
  );
  const handleAcceptServer = useCallback(
    (mutationId: string) =>
      runConflictAction(
        mutationId,
        (ctx) => ctx.runtime.engine.resolveConflictAcceptServer(mutationId),
        { successTitle: t("document.saved"), errorTitle: t("common.unknownError") },
      ),
    [runConflictAction, t],
  );
  const handleManualMerge = useCallback(
    (mutationId: string, mergedMarkdown: string) =>
      runConflictAction(
        mutationId,
        (ctx) => ctx.runtime.engine.resolveConflictManualMerge(mutationId, mergedMarkdown),
        { successTitle: t("document.saved"), errorTitle: t("common.unknownError") },
      ),
    [runConflictAction, t],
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
  const webSync = useOptionalWebSyncContext();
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
      isDegraded: webSync.snapshot.degradedState.degraded,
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
  const webSync = useOptionalWebSyncContext();
  const { conflicts } = useSyncConflicts();
  const spacesQuery = useInkadeSpaces();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const documentIdentities = useConflictDocumentIdentities(
    webSync?.runtime.replicaStore ?? null,
    conflicts,
    spaces,
  );

  const defaultSpaceId = useMemo<SpaceId>(
    () => spaces[0]?.id ?? asSpaceId("spc_default"),
    [spaces],
  );

  const conflictHandlers = useConflictResolutionHandlers(webSync, conflicts, defaultSpaceId);
  if (!webSync) return null;

  return (
    <ConflictResolutionDialog
      busyMutationId={conflictHandlers.busyMutationId}
      conflicts={conflicts}
      documentIdentities={documentIdentities}
      focusedMutationId={webSync.focusedConflictMutationId}
      onAcceptServer={conflictHandlers.handleAcceptServer}
      onDuplicateAsNew={conflictHandlers.handleDuplicateAsNew}
      onKeepLocal={conflictHandlers.handleKeepLocal}
      onManualMerge={conflictHandlers.handleManualMerge}
      onOpenChange={webSync.setConflictDrawerOpen}
      open={webSync.conflictDrawerOpen}
      resolveReturnFocus={resolveSyncPillTrigger}
    />
  );
}
