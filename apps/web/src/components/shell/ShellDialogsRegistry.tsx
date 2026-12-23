import { invalidateAllWorkspaceCaches } from "../../lib/query-invalidation.ts";
import { isDocumentSavedView, QUICK_CAPTURE_DESTINATIONS, QUICK_CAPTURE_INTENTS } from "@inkade/core";
import { detectTauriRuntime } from "@inkade/desktop/bridge";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSavedViews, useInkadeSpaces } from "@inkade/client-runtime";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogDescription,
  DialogPopup,
  DialogTitle,
  INKADE_MEDIA_QUERIES,
  InkadeOverlayAnchorProvider,
  InkadePaperScopeProvider,
} from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { buildWorkspaceContextPackExportRequest } from "../../features/context-pack/context-pack-export-requests.ts";
import { useReadOnlyMode } from "../../features/shell/embed-host-bridge.ts";
import { useAppNavigation } from "../../features/shell/navigation.ts";
import { SessionExitGuardHost } from "../../features/sync/SessionExitGuardHost.tsx";
import { useThemePreference } from "../../features/shell/preferences-store.ts";
import { SidePeekDrawer } from "../../features/shell/SidePeekDrawer.tsx";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { getEffectiveServerBaseUrl } from "../../lib/api.ts";
import {
  applyRemoteDesktopConnection,
  readDesktopDataDirPreference,
  readDesktopModePreference,
} from "../../lib/desktop-runtime.ts";
import { lazyNamed } from "../../router/lazy-named.ts";

const LazySettingsModal = lazyNamed(() => import("../SettingsModal.tsx"), "SettingsModal");
const LazyGlobalCommandPalette = lazyNamed(() => import("../GlobalCommandPalette.tsx"), "GlobalCommandPalette");
const LazyQuickCaptureDrawer = lazyNamed(() => import("../QuickCaptureDrawer.tsx"), "QuickCaptureDrawer");
const LazyCreateSpaceDialog = lazyNamed(() => import("../CreateSpaceDialog.tsx"), "CreateSpaceDialog");
const LazySpaceEntitySchemaDialog = lazyNamed(
  () => import("../../features/spaces/SpaceEntitySchemaDialog.tsx"),
  "SpaceEntitySchemaDialog",
);
const LazySavedViewCreateDialog = lazyNamed(() => import("../SavedViewCreateDialog.tsx"), "SavedViewCreateDialog");
const LazyDigitalGardenDialog = lazyNamed(() => import("../DigitalGardenDialog.tsx"), "DigitalGardenDialog");
const LazyGlobalShortcutsDrawer = lazyNamed(() => import("../GlobalShortcutsDrawer.tsx"), "GlobalShortcutsDrawer");
const LazyOnboardingGuideCard = lazyNamed(() => import("../OnboardingGuideCard.tsx"), "OnboardingGuideCard");
const LazyDesktopModeOnboarding = lazyNamed(() => import("../../features/desktop/DesktopModeOnboarding.tsx"), "DesktopModeOnboarding");
const LazyDispatchAdeDialog = lazyNamed(() => import("../../features/shell/DispatchAdeDialog.tsx"), "DispatchAdeDialog");
const LazyBriefingsDialog = lazyNamed(() => import("../../features/inbox/BriefingsDialog.tsx"), "BriefingsDialog");
const LazyContextPackExportDialog = lazyNamed(() => import("../../features/context-pack/ContextPackExportDialog.tsx"), "ContextPackExportDialog");

function LazyDialogGate({ open, children }: { readonly open: boolean; readonly children: React.ReactNode }): React.ReactElement | null {
  const [hasOpened, setHasOpened] = useState(open);
  useEffect(() => { if (open) setHasOpened(true); }, [open]);
  if (!hasOpened && !open) return null;
  return <Suspense fallback={null}>{children}</Suspense>;
}

export interface ShellUnsavedBlockerState {
  readonly blocked: boolean;
  readonly leavingSavePending: boolean;
  readonly confirmMessage?: string | undefined;
  readonly hasSaveAndLeave: boolean;
  readonly onKeepEditing: () => void;
  readonly onDiscardAndLeave: () => void;
  readonly onSaveAndLeave: () => void;
}

export interface ShellDialogsRegistryProps {
  readonly unsavedBlocker: ShellUnsavedBlockerState;
  readonly anchor?: HTMLElement | null | React.RefObject<HTMLElement | null> | undefined;
  readonly paperSepia?: boolean | undefined;
}

function OnboardingModalDialog({
  anchor,
  paperSepia,
}: {
  readonly anchor?: HTMLElement | null | React.RefObject<HTMLElement | null> | undefined;
  readonly paperSepia?: boolean | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const isTauriDesktop = useMemo(() => detectTauriRuntime() !== null, []);
  const onboardingOpen = useWorkspaceShellStore((s) => s.onboardingOpen);
  const setOnboardingOpen = useWorkspaceShellStore((s) => s.setOnboardingOpen);
  const openQuickCapture = useWorkspaceShellStore((s) => s.openQuickCapture);
  const openCreateSpaceDialog = useWorkspaceShellStore((s) => s.openCreateSpaceDialog);

  return (
    <Dialog onOpenChange={setOnboardingOpen} open={onboardingOpen}>
      <DialogPopup anchor={anchor} className="max-w-2xl p-0" paperSepia={paperSepia} showCloseButton={false}>
        <DialogTitle className="sr-only">{t("library.onboarding.title")}</DialogTitle>
        <DialogDescription className="sr-only">{t("library.onboarding.subtitle")}</DialogDescription>
        <LazyDialogGate open={onboardingOpen}>
          <LazyOnboardingGuideCard
            className="border-0 shadow-none" forceVisible onAfterDismiss={() => setOnboardingOpen(false)}
            onCaptureLink={() => { setOnboardingOpen(false); openQuickCapture({ intent: QUICK_CAPTURE_INTENTS.byKey.Note, destination: QUICK_CAPTURE_DESTINATIONS.byKey.Inbox }); }}
            onCreateNote={() => { setOnboardingOpen(false); openQuickCapture({ intent: QUICK_CAPTURE_INTENTS.byKey.Note, destination: QUICK_CAPTURE_DESTINATIONS.byKey.Inbox }); }}
            onCreateSpace={() => { setOnboardingOpen(false); openCreateSpaceDialog(); }}
            onOpenToday={() => { setOnboardingOpen(false); void navigate({ to: "/daily" }); }}
            variant="card"
          />
          {isTauriDesktop ? (
            <div className="border-t border-border/70 p-4">
              <LazyDesktopModeOnboarding
                initialDataDir={readDesktopDataDirPreference() ?? ""}
                initialMode={readDesktopModePreference() ?? "local"}
                initialRemoteUrl={/^https?:\/\//i.test(getEffectiveServerBaseUrl()) ? getEffectiveServerBaseUrl() : ""}
                onConnectedRemote={async (remoteUrl) => {
                  applyRemoteDesktopConnection(remoteUrl);
                  await invalidateAllWorkspaceCaches(queryClient);
                  setOnboardingOpen(false);
                }}
                onLocalStarted={async () => { await invalidateAllWorkspaceCaches(queryClient); setOnboardingOpen(false); }}
              />
            </div>
          ) : null}
        </LazyDialogGate>
      </DialogPopup>
    </Dialog>
  );
}

function UnsavedBlockerAlertDialog({
  unsavedBlocker,
  anchor,
  paperSepia,
}: {
  readonly unsavedBlocker: ShellUnsavedBlockerState;
  readonly anchor?: HTMLElement | null | React.RefObject<HTMLElement | null> | undefined;
  readonly paperSepia?: boolean | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <AlertDialog
      onOpenChange={(nextOpen) => { if (!nextOpen && !unsavedBlocker.leavingSavePending) unsavedBlocker.onKeepEditing(); }}
      open={unsavedBlocker.blocked}
    >
      <AlertDialogPopup anchor={anchor} paperSepia={paperSepia}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("document.unsavedDialogTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{unsavedBlocker.confirmMessage || t("document.unsavedConfirmMessage")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button disabled={unsavedBlocker.leavingSavePending} onClick={unsavedBlocker.onKeepEditing} variant="outline">{t("document.unsavedActionKeepEditing")}</Button>
          <Button disabled={unsavedBlocker.leavingSavePending} onClick={unsavedBlocker.onDiscardAndLeave} variant="destructive-outline">{t("document.unsavedActionDiscard")}</Button>
          {unsavedBlocker.hasSaveAndLeave ? (
            <Button loading={unsavedBlocker.leavingSavePending} onClick={unsavedBlocker.onSaveAndLeave}>{t("document.unsavedActionSaveAndLeave")}</Button>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

export function ShellDialogsRegistry({
  unsavedBlocker,
  anchor,
  paperSepia,
}: ShellDialogsRegistryProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const isReadOnly = useReadOnlyMode();
  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const { effectiveTheme, toggleLightDark } = useThemePreference();

  const commandOpen = useWorkspaceShellStore((s) => s.commandOpen);
  const setCommandOpen = useWorkspaceShellStore((s) => s.setCommandOpen);
  const quickCaptureOpen = useWorkspaceShellStore((s) => s.quickCaptureOpen);
  const setQuickCaptureOpen = useWorkspaceShellStore((s) => s.setQuickCaptureOpen);
  const quickCapturePrefill = useWorkspaceShellStore((s) => s.quickCapturePrefill);
  const openQuickCapture = useWorkspaceShellStore((s) => s.openQuickCapture);
  const spaceDialog = useWorkspaceShellStore((s) => s.spaceDialog);
  const setSpaceDialogOpen = useWorkspaceShellStore((s) => s.setSpaceDialogOpen);
  const spaceSchemaDialog = useWorkspaceShellStore((s) => s.spaceSchemaDialog);
  const closeSpaceSchemaDialog = useWorkspaceShellStore((s) => s.closeSpaceSchemaDialog);
  const savedViewDialogOpen = useWorkspaceShellStore((s) => s.savedViewDialogOpen);
  const savedViewDialogDraft = useWorkspaceShellStore((s) => s.savedViewDialogDraft);
  const setSavedViewDialogOpen = useWorkspaceShellStore((s) => s.setSavedViewDialogOpen);
  const briefingsDialogOpen = useWorkspaceShellStore((s) => s.briefingsDialogOpen);
  const setBriefingsDialogOpen = useWorkspaceShellStore((s) => s.setBriefingsDialogOpen);
  const gardenDialog = useWorkspaceShellStore((s) => s.gardenDialog);
  const setGardenDialogOpen = useWorkspaceShellStore((s) => s.setGardenDialogOpen);
  const shortcutsOpen = useWorkspaceShellStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useWorkspaceShellStore((s) => s.setShortcutsOpen);
  const settingsModalOpen = useWorkspaceShellStore((s) => s.settingsModalOpen);
  const settingsModalSection = useWorkspaceShellStore((s) => s.settingsModalSection);
  const setSettingsModalOpen = useWorkspaceShellStore((s) => s.setSettingsModalOpen);
  const dispatchDialogTarget = useWorkspaceShellStore((s) => s.dispatchDialogTarget);
  const openDispatchAdeDialog = useWorkspaceShellStore((s) => s.openDispatchAdeDialog);
  const contextPackExportDraft = useWorkspaceShellStore((s) => s.contextPackExportDraft);
  const openContextPackExport = useWorkspaceShellStore((s) => s.openContextPackExport);

  const spacesQuery = useInkadeSpaces();
  const savedViewsQuery = useInkadeSavedViews();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const activeSchemaSpace = useMemo(
    () =>
      spaceSchemaDialog.spaceId
        ? spaces.find((space) => space.id === spaceSchemaDialog.spaceId) ?? null
        : null,
    [spaceSchemaDialog.spaceId, spaces],
  );
  const savedViewsCount = useMemo(() => (savedViewsQuery.data ?? []).filter(isDocumentSavedView).length, [savedViewsQuery.data]);

  const handleExportContextPack = (): void => {
    if (!isDesktop) setQuickCaptureOpen(false);
    openContextPackExport(
      buildWorkspaceContextPackExportRequest({ source: "command_palette", t }),
    );
  };

  const dialogsContent = (
    <>
      <SessionExitGuardHost />
      <LazyDialogGate open={commandOpen}>
        <LazyGlobalCommandPalette effectiveTheme={effectiveTheme} onNewDocument={() => navigation.openNewDocument?.()} onExportContextPack={handleExportContextPack} onOpenChange={setCommandOpen} onQuickCapture={() => openQuickCapture()} onToggleTheme={toggleLightDark} open={commandOpen} />
      </LazyDialogGate>
      <LazyDialogGate open={quickCaptureOpen}>
        <LazyQuickCaptureDrawer onOpenChange={setQuickCaptureOpen} open={quickCaptureOpen} prefill={quickCapturePrefill} spaces={spaces} />
      </LazyDialogGate>
      <LazyDialogGate open={spaceDialog.open}>
        <LazyCreateSpaceDialog defaultParentId={spaceDialog.defaultParentId} editingSpace={spaceDialog.editingSpace} onOpenChange={setSpaceDialogOpen} open={spaceDialog.open} spaces={spaces} />
      </LazyDialogGate>
      <LazyDialogGate open={spaceSchemaDialog.open && Boolean(activeSchemaSpace)}>
        {activeSchemaSpace ? (
          <LazySpaceEntitySchemaDialog
            defaultEntityType={spaceSchemaDialog.defaultEntityType}
            lockEntityType={spaceSchemaDialog.lockEntityType}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) closeSpaceSchemaDialog();
            }}
            open={spaceSchemaDialog.open}
            projectId={spaceSchemaDialog.projectId}
            readOnly={isReadOnly}
            spaceId={activeSchemaSpace.id}
            spaceName={activeSchemaSpace.name}
          />
        ) : null}
      </LazyDialogGate>
      <LazyDialogGate open={savedViewDialogOpen}>
        <LazySavedViewCreateDialog
          existingCount={savedViewsCount}
          initialDraft={savedViewDialogDraft}
          onOpenChange={setSavedViewDialogOpen}
          open={savedViewDialogOpen}
          spaces={spaces}
        />
      </LazyDialogGate>
      <LazyDialogGate open={gardenDialog.open}>
        <LazyDigitalGardenDialog onOpenChange={setGardenDialogOpen} open={gardenDialog.open} presetSource={gardenDialog.presetSource} />
      </LazyDialogGate>
      <LazyDialogGate open={shortcutsOpen}>
        <LazyGlobalShortcutsDrawer onOpenChange={setShortcutsOpen} open={shortcutsOpen} />
      </LazyDialogGate>
      <LazyDialogGate open={dispatchDialogTarget !== null}>
        <LazyDispatchAdeDialog onClose={() => openDispatchAdeDialog(null)} target={dispatchDialogTarget} />
      </LazyDialogGate>
      <LazyDialogGate open={briefingsDialogOpen}>
        <LazyBriefingsDialog onOpenChange={setBriefingsDialogOpen} open={briefingsDialogOpen} />
      </LazyDialogGate>
      <LazyDialogGate open={contextPackExportDraft !== null}>
        <LazyContextPackExportDialog open={contextPackExportDraft !== null} />
      </LazyDialogGate>
      <OnboardingModalDialog anchor={anchor} paperSepia={paperSepia} />
      <LazyDialogGate open={settingsModalOpen}>
        <LazySettingsModal initialSection={settingsModalSection} onOpenChange={setSettingsModalOpen} open={settingsModalOpen} />
      </LazyDialogGate>
      <SidePeekDrawer />
      <UnsavedBlockerAlertDialog anchor={anchor} paperSepia={paperSepia} unsavedBlocker={unsavedBlocker} />
    </>
  );

  return (
    <InkadeOverlayAnchorProvider anchor={anchor}>
      {paperSepia !== undefined ? (
        <InkadePaperScopeProvider sepia={paperSepia}>{dialogsContent}</InkadePaperScopeProvider>
      ) : (
        dialogsContent
      )}
    </InkadeOverlayAnchorProvider>
  );
}
