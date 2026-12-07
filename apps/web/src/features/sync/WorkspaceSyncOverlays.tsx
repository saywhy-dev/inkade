import { asSpaceId, type DocumentKind, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces, useSyncConflicts } from "@inkade/sdk/react";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { isAuthOfflineFallbackActive } from "../../lib/auth-reachability.ts";
import { isNativeMobileShell } from "../../lib/mobile-shell.ts";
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
import { useOptionalWebSyncContext } from "./WebSyncProvider.tsx";

export interface ConnectedSyncStatusPillProps {
  readonly onOpenSyncSettings?: (() => void) | undefined;
}

export function ConnectedSyncStatusPill({
  onOpenSyncSettings,
}: ConnectedSyncStatusPillProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const webSync = useOptionalWebSyncContext();
  // The native shell owns sync/offline affordances; rendering the web pill as well
  // produces two simultaneous offline indicators inside the same WebView.
  if (!webSync || isNativeMobileShell()) return null;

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

export interface WorkspaceSyncOverlaysProps {
  readonly onOpenRelogin?: (() => void) | undefined;
  readonly onOpenSyncSettings?: (() => void) | undefined;
}

export function WorkspaceSyncOverlays({
  onOpenRelogin,
  onOpenSyncSettings,
}: WorkspaceSyncOverlaysProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const webSync = useOptionalWebSyncContext();
  const { conflicts } = useSyncConflicts();
  const spacesQuery = useInkadeSpaces();
  const [pwaDismissed, setPwaDismissed] = useState(false);
  const [domainMigrationIgnored, setDomainMigrationIgnored] = useState(false);
  const [busyMutationId, setBusyMutationId] = useState<string | null>(null);

  const defaultSpaceId = useMemo<SpaceId>(
    () => spacesQuery.data?.[0]?.id ?? asSpaceId("spc_default"),
    [spacesQuery.data],
  );

  const handleKeepLocal = useCallback(
    async (mutationId: string) => {
      if (!webSync) return;
      setBusyMutationId(mutationId);
      try {
        await webSync.runtime.engine.resolveConflictKeepLocal(mutationId);
        inkadeNotifier.success(t("document.saved"));
      } catch (err) {
        inkadeNotifier.error(t("common.unknownError"), err);
      } finally {
        setBusyMutationId(null);
      }
    },
    [t, webSync],
  );

  const handleAcceptServer = useCallback(
    async (mutationId: string) => {
      if (!webSync) return;
      setBusyMutationId(mutationId);
      try {
        await webSync.runtime.engine.resolveConflictAcceptServer(mutationId);
        inkadeNotifier.success(t("document.saved"));
      } catch (err) {
        inkadeNotifier.error(t("common.unknownError"), err);
      } finally {
        setBusyMutationId(null);
      }
    },
    [t, webSync],
  );

  const handleManualMerge = useCallback(
    async (mutationId: string, mergedMarkdown: string) => {
      if (!webSync) return;
      setBusyMutationId(mutationId);
      try {
        await webSync.runtime.engine.resolveConflictManualMerge(mutationId, mergedMarkdown);
        inkadeNotifier.success(t("document.saved"));
      } catch (err) {
        inkadeNotifier.error(t("common.unknownError"), err);
      } finally {
        setBusyMutationId(null);
      }
    },
    [t, webSync],
  );

  const handleDuplicateAsNew = useCallback(
    async (mutationId: string) => {
      if (!webSync) return;
      setBusyMutationId(mutationId);
      try {
        const target = conflicts.find((item) => item.mutationId === mutationId);
        const entityId = target?.conflictDetail?.entityId;
        const existing = entityId
          ? await webSync.runtime.replicaStore.getEntity<{
              readonly spaceId?: SpaceId;
              readonly title?: string;
              readonly kind?: DocumentKind;
            }>("document", entityId)
          : null;
        const spaceId = existing?.data?.spaceId ?? existing?.spaceId ?? defaultSpaceId;
        const baseTitle = existing?.data?.title ?? entityId ?? t("common.untitled");
        const kind: DocumentKind = existing?.data?.kind ?? "article";

        await webSync.runtime.engine.resolveConflictDuplicateAsNew(mutationId, {
          spaceId,
          title: `${baseTitle} — ${t("sync.conflictYourDraft")}`,
          kind,
        });
        inkadeNotifier.success(t("document.saved"));
      } catch (err) {
        inkadeNotifier.error(t("common.unknownError"), err);
      } finally {
        setBusyMutationId(null);
      }
    },
    [conflicts, defaultSpaceId, t, webSync],
  );

  if (!webSync) return null;

  const runOverlayAction = (action: () => Promise<unknown>): void => {
    void action().catch((err) => {
      inkadeNotifier.error(t("common.unknownError"), err);
    });
  };

  const { snapshot, pwaUpdate } = webSync;
  const hasPendingOrDirty =
    snapshot.syncState.pendingCount > 0 || snapshot.syncState.inFlightCount > 0;
  const showSafariNotice = snapshot.safariItpRisk && !webSync.safariItpDismissed && !webSync.runtime.embed;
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
  const hasAnyBanner =
    snapshot.authAction !== null ||
    snapshot.quotaDegradedLevel > 0 ||
    showPwaUpdate ||
    showSafariNotice ||
    domainMigrationResult !== null;

  return (
    <>
      {hasAnyBanner ? (
        <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/60 bg-background/95 px-3 py-2">
          <AuthSyncBanner
            action={snapshot.authAction}
            onExportEscapeZip={() => runOverlayAction(() => webSync.exportEscapeZip())}
            onSignInToResume={() => {
              if (onOpenRelogin) {
                onOpenRelogin();
              } else {
                runOverlayAction(() => webSync.runtime.resumeAfterRelogin());
              }
            }}
          />
          <QuotaDegradedBanner
            onExportEscapeZip={() => runOverlayAction(() => webSync.exportEscapeZip())}
            onOpenSyncSettings={onOpenSyncSettings}
            quotaDegradedLevel={snapshot.quotaDegradedLevel}
          />
          <PwaUpdatePromptBanner
            hasPendingOrDirty={hasPendingOrDirty}
            onDismissLater={() => setPwaDismissed(true)}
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
            onIgnore={() => setDomainMigrationIgnored(true)}
            onMigrateQueue={() => runOverlayAction(() => webSync.runtime.migrateFromPreviousNamespace())}
          />
        </div>
      ) : null}

      <ConflictResolutionDrawer
        busyMutationId={busyMutationId}
        conflicts={conflicts}
        onAcceptServer={handleAcceptServer}
        onDuplicateAsNew={handleDuplicateAsNew}
        onKeepLocal={handleKeepLocal}
        onManualMerge={handleManualMerge}
        onOpenChange={webSync.setConflictDrawerOpen}
        open={webSync.conflictDrawerOpen}
      />
    </>
  );
}
