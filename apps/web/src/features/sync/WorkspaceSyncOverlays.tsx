import { asSpaceId, type DocumentKind, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces, useSyncConflicts } from "@inkade/sdk/react";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { isAuthOfflineFallbackActive } from "../../lib/auth-reachability.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { ConflictResolutionDrawer } from "./ConflictResolutionDrawer.tsx";
import {
  AuthSyncBanner,
  DomainMigrationBanner,
  PwaUpdatePromptBanner,
  QuotaDegradedBanner,
  SafariItpNoticeBanner,
} from "./SyncGuardBanners.tsx";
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
      onExportEscapeZip={() => runSafe(() => webSync.exportEscapeZip())}
      onOpenConflicts={() => webSync.setConflictDrawerOpen(true)}
      onOpenSyncSettings={onOpenSyncSettings}
      onSyncNow={() => runSafe(() => webSync.triggerSyncNow())}
      state={webSync.snapshot.syncState}
    />
  );
}

function useConflictResolutionHandlers(
  webSync: WebSyncContextValue | null,
  conflicts: readonly OutboxMutationRecord[],
  defaultSpaceId: SpaceId,
) {
  const { t } = useInkadeTranslation();
  const [busyMutationId, setBusyMutationId] = useState<string | null>(null);

  const runConflictAction = useCallback(
    async (mutationId: string, action: (ctx: WebSyncContextValue) => Promise<void>) => {
      if (!webSync) return;
      setBusyMutationId(mutationId);
      try {
        await action(webSync);
        inkadeNotifier.success(t("document.saved"));
      } catch (err) {
        inkadeNotifier.error(t("common.unknownError"), err);
      } finally {
        setBusyMutationId(null);
      }
    },
    [t, webSync],
  );

  const handleKeepLocal = useCallback(
    (mutationId: string) =>
      runConflictAction(mutationId, (ctx) => ctx.runtime.engine.resolveConflictKeepLocal(mutationId)),
    [runConflictAction],
  );
  const handleAcceptServer = useCallback(
    (mutationId: string) =>
      runConflictAction(mutationId, (ctx) => ctx.runtime.engine.resolveConflictAcceptServer(mutationId)),
    [runConflictAction],
  );
  const handleManualMerge = useCallback(
    (mutationId: string, mergedMarkdown: string) =>
      runConflictAction(mutationId, (ctx) =>
        ctx.runtime.engine.resolveConflictManualMerge(mutationId, mergedMarkdown),
      ),
    [runConflictAction],
  );
  const handleDuplicateAsNew = useCallback(
    (mutationId: string) =>
      runConflictAction(mutationId, async (ctx) => {
        const target = conflicts.find((item) => item.mutationId === mutationId);
        const entityId = target?.conflictDetail?.entityId;
        const existing = entityId
          ? await ctx.runtime.replicaStore.getEntity<{
              readonly spaceId?: SpaceId;
              readonly title?: string;
              readonly kind?: DocumentKind;
            }>("document", entityId)
          : null;
        await ctx.runtime.engine.resolveConflictDuplicateAsNew(mutationId, {
          spaceId: existing?.data?.spaceId ?? existing?.spaceId ?? defaultSpaceId,
          title: `${existing?.data?.title ?? entityId ?? t("common.untitled")} — ${t("sync.conflictYourDraft")}`,
          kind: existing?.data?.kind ?? "article",
        });
      }),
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

interface SyncGuardBannerStackProps {
  readonly webSync: WebSyncContextValue;
  readonly pwaDismissed: boolean;
  readonly domainMigrationIgnored: boolean;
  readonly onDismissPwa: () => void;
  readonly onIgnoreDomainMigration: () => void;
  readonly onOpenRelogin?: (() => void) | undefined;
  readonly onOpenSyncSettings?: (() => void) | undefined;
}

function SyncGuardBannerStack({
  webSync,
  pwaDismissed,
  domainMigrationIgnored,
  onDismissPwa,
  onIgnoreDomainMigration,
  onOpenRelogin,
  onOpenSyncSettings,
}: SyncGuardBannerStackProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { snapshot, pwaUpdate } = webSync;
  const runOverlayAction = (action: () => Promise<unknown>): void => {
    void action().catch((err) => {
      inkadeNotifier.error(t("common.unknownError"), err);
    });
  };

  const hasPendingOrDirty =
    snapshot.syncState.pendingCount > 0 || snapshot.syncState.inFlightCount > 0;
  const showSafariNotice =
    snapshot.safariItpRisk && !webSync.safariItpDismissed && !webSync.runtime.embed;
  const showPwaUpdate =
    snapshot.syncState.online &&
    !isAuthOfflineFallbackActive() &&
    (pwaUpdate.updateAvailable || pwaUpdate.preloadErrorDetected) &&
    !pwaDismissed;
  const domainMigrationResult =
    snapshot.domainMigration !== null && !domainMigrationIgnored
      ? {
          migrated: true as const,
          previousOrigin: snapshot.domainMigration.previousOrigin,
          nextOrigin: snapshot.domainMigration.nextOrigin,
        }
      : null;

  if (
    snapshot.authAction === null &&
    snapshot.quotaDegradedLevel <= 0 &&
    !showPwaUpdate &&
    !showSafariNotice &&
    domainMigrationResult === null
  ) {
    return null;
  }

  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/60 bg-background/95 px-3 py-2">
      <AuthSyncBanner
        action={snapshot.authAction}
        onExportEscapeZip={() => runOverlayAction(() => webSync.exportEscapeZip())}
        onSignInToResume={() => {
          if (onOpenRelogin) onOpenRelogin();
          else runOverlayAction(() => webSync.runtime.resumeAfterRelogin());
        }}
      />
      <QuotaDegradedBanner
        onExportEscapeZip={() => runOverlayAction(() => webSync.exportEscapeZip())}
        onOpenSyncSettings={onOpenSyncSettings}
        quotaDegradedLevel={snapshot.quotaDegradedLevel}
      />
      <PwaUpdatePromptBanner
        hasPendingOrDirty={hasPendingOrDirty}
        onDismissLater={onDismissPwa}
        onUpdateSafely={() => runOverlayAction(() => webSync.applyPwaUpdateSafely())}
        updateAvailable={showPwaUpdate}
        updating={pwaUpdate.updating}
      />
      <SafariItpNoticeBanner
        hasPendingOutbox={hasPendingOrDirty}
        onDismiss={webSync.dismissSafariItp}
        onExportEscapeZip={() => runOverlayAction(() => webSync.exportEscapeZip())}
        showSafariItpNotice={showSafariNotice}
      />
      <DomainMigrationBanner
        domainMigration={domainMigrationResult}
        onIgnore={onIgnoreDomainMigration}
        onMigrateQueue={() => runOverlayAction(() => webSync.runtime.migrateFromPreviousNamespace())}
      />
    </div>
  );
}

export interface WorkspaceSyncOverlaysProps {
  readonly onOpenRelogin?: (() => void) | undefined;
  readonly onOpenSyncSettings?: (() => void) | undefined;
}

export function WorkspaceSyncOverlays({
  onOpenRelogin,
  onOpenSyncSettings,
}: WorkspaceSyncOverlaysProps): React.ReactElement | null {
  const webSync = useOptionalWebSyncContext();
  const { conflicts } = useSyncConflicts();
  const spacesQuery = useInkadeSpaces();
  const [pwaDismissed, setPwaDismissed] = useState(false);
  const [domainMigrationIgnored, setDomainMigrationIgnored] = useState(false);

  const defaultSpaceId = useMemo<SpaceId>(
    () => spacesQuery.data?.[0]?.id ?? asSpaceId("spc_default"),
    [spacesQuery.data],
  );

  const conflictHandlers = useConflictResolutionHandlers(webSync, conflicts, defaultSpaceId);
  if (!webSync) return null;

  return (
    <>
      <SyncGuardBannerStack
        domainMigrationIgnored={domainMigrationIgnored}
        onDismissPwa={() => setPwaDismissed(true)}
        onIgnoreDomainMigration={() => setDomainMigrationIgnored(true)}
        onOpenRelogin={onOpenRelogin}
        onOpenSyncSettings={onOpenSyncSettings}
        pwaDismissed={pwaDismissed}
        webSync={webSync}
      />
      <ConflictResolutionDrawer
        busyMutationId={conflictHandlers.busyMutationId}
        conflicts={conflicts}
        onAcceptServer={conflictHandlers.handleAcceptServer}
        onDuplicateAsNew={conflictHandlers.handleDuplicateAsNew}
        onKeepLocal={conflictHandlers.handleKeepLocal}
        onManualMerge={conflictHandlers.handleManualMerge}
        onOpenChange={webSync.setConflictDrawerOpen}
        open={webSync.conflictDrawerOpen}
      />
    </>
  );
}
