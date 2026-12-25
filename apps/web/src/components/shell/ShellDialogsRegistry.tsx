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
import React, { Component, Suspense, useEffect, useMemo, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { buildWorkspaceContextPackExportRequest } from "../../features/context-pack/context-pack-export-requests.ts";
import { useReadOnlyMode } from "../../features/shell/embed-host-bridge.ts";
import { useAppNavigation } from "../../features/shell/navigation.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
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
import { createLazyNamedLoader } from "../../router/lazy-named.ts";

const settingsModalLoader = createLazyNamedLoader(() => import("../SettingsModal.tsx"), "SettingsModal");
const globalCommandPaletteLoader = createLazyNamedLoader(() => import("../GlobalCommandPalette.tsx"), "GlobalCommandPalette");
const quickCaptureDrawerLoader = createLazyNamedLoader(() => import("../QuickCaptureDrawer.tsx"), "QuickCaptureDrawer");
const createSpaceDialogLoader = createLazyNamedLoader(() => import("../CreateSpaceDialog.tsx"), "CreateSpaceDialog");
const spaceEntitySchemaDialogLoader = createLazyNamedLoader(
  () => import("../../features/spaces/SpaceEntitySchemaDialog.tsx"),
  "SpaceEntitySchemaDialog",
);
const savedViewCreateDialogLoader = createLazyNamedLoader(() => import("../SavedViewCreateDialog.tsx"), "SavedViewCreateDialog");
const digitalGardenDialogLoader = createLazyNamedLoader(() => import("../DigitalGardenDialog.tsx"), "DigitalGardenDialog");
const globalShortcutsDrawerLoader = createLazyNamedLoader(() => import("../GlobalShortcutsDrawer.tsx"), "GlobalShortcutsDrawer");
const onboardingGuideCardLoader = createLazyNamedLoader(() => import("../OnboardingGuideCard.tsx"), "OnboardingGuideCard");
const desktopModeOnboardingLoader = createLazyNamedLoader(() => import("../../features/desktop/DesktopModeOnboarding.tsx"), "DesktopModeOnboarding");
const dispatchAdeDialogLoader = createLazyNamedLoader(() => import("../../features/shell/DispatchAdeDialog.tsx"), "DispatchAdeDialog");
const briefingsDialogLoader = createLazyNamedLoader(() => import("../../features/inbox/BriefingsDialog.tsx"), "BriefingsDialog");
const contextPackExportDialogLoader = createLazyNamedLoader(() => import("../../features/context-pack/ContextPackExportDialog.tsx"), "ContextPackExportDialog");

interface DialogLazyErrorBoundaryProps {
  readonly open: boolean;
  readonly errorTitle: string;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onResetLazy?: (() => void) | undefined;
  readonly children: React.ReactNode;
}

interface DialogLazyErrorBoundaryState {
  readonly hasError: boolean;
}

class DialogLazyErrorBoundary extends Component<
  DialogLazyErrorBoundaryProps,
  DialogLazyErrorBoundaryState
> {
  override state: DialogLazyErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): DialogLazyErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidUpdate(prevProps: DialogLazyErrorBoundaryProps): void {
    if (!prevProps.open && this.props.open && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  override componentDidCatch(error: unknown): void {
    // Reset the cached React.lazy instance so the next open retries the dynamic import,
    // and close the dialog state so the user can reopen cleanly after reconnecting.
    this.props.onResetLazy?.();
    this.props.onOpenChange?.(false);
    inkadeNotifier.error(this.props.errorTitle, error);
  }

  override render(): React.ReactNode {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

export function LazyDialogGate({
  open,
  onOpenChange,
  onResetLazy,
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onResetLazy?: (() => void) | undefined;
  readonly children: React.ReactNode;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [hasOpened, setHasOpened] = useState(open);
  useEffect(() => { if (open) setHasOpened(true); }, [open]);
  if (!hasOpened && !open) return null;
  return (
    <DialogLazyErrorBoundary
      errorTitle={t("common.unknownError")}
      onOpenChange={onOpenChange}
      onResetLazy={onResetLazy}
      open={open}
    >
      <Suspense fallback={null}>{children}</Suspense>
    </DialogLazyErrorBoundary>
  );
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

  const LazyOnboardingGuideCard = onboardingGuideCardLoader.get();
  const LazyDesktopModeOnboarding = desktopModeOnboardingLoader.get();

  return (
    <Dialog onOpenChange={setOnboardingOpen} open={onboardingOpen}>
      <DialogPopup anchor={anchor} className="max-w-2xl p-0" paperSepia={paperSepia} showCloseButton={false}>
        <DialogTitle className="sr-only">{t("library.onboarding.title")}</DialogTitle>
        <DialogDescription className="sr-only">{t("library.onboarding.subtitle")}</DialogDescription>
        <LazyDialogGate
          onOpenChange={setOnboardingOpen}
          onResetLazy={() => {
            onboardingGuideCardLoader.reset();
            desktopModeOnboardingLoader.reset();
          }}
          open={onboardingOpen}
        >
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
  const closeContextPackExport = useWorkspaceShellStore((s) => s.closeContextPackExport);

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

  const LazyGlobalCommandPalette = globalCommandPaletteLoader.get();
  const LazyQuickCaptureDrawer = quickCaptureDrawerLoader.get();
  const LazyCreateSpaceDialog = createSpaceDialogLoader.get();
  const LazySpaceEntitySchemaDialog = spaceEntitySchemaDialogLoader.get();
  const LazySavedViewCreateDialog = savedViewCreateDialogLoader.get();
  const LazyDigitalGardenDialog = digitalGardenDialogLoader.get();
  const LazyGlobalShortcutsDrawer = globalShortcutsDrawerLoader.get();
  const LazyDispatchAdeDialog = dispatchAdeDialogLoader.get();
  const LazyBriefingsDialog = briefingsDialogLoader.get();
  const LazyContextPackExportDialog = contextPackExportDialogLoader.get();
  const LazySettingsModal = settingsModalLoader.get();

  const dialogsContent = (
    <>
      <SessionExitGuardHost />
      <LazyDialogGate onOpenChange={setCommandOpen} onResetLazy={globalCommandPaletteLoader.reset} open={commandOpen}>
        <LazyGlobalCommandPalette effectiveTheme={effectiveTheme} onNewDocument={() => navigation.openNewDocument?.()} onExportContextPack={handleExportContextPack} onOpenChange={setCommandOpen} onQuickCapture={() => openQuickCapture()} onToggleTheme={toggleLightDark} open={commandOpen} />
      </LazyDialogGate>
      <LazyDialogGate onOpenChange={setQuickCaptureOpen} onResetLazy={quickCaptureDrawerLoader.reset} open={quickCaptureOpen}>
        <LazyQuickCaptureDrawer onOpenChange={setQuickCaptureOpen} open={quickCaptureOpen} prefill={quickCapturePrefill} spaces={spaces} />
      </LazyDialogGate>
      <LazyDialogGate onOpenChange={setSpaceDialogOpen} onResetLazy={createSpaceDialogLoader.reset} open={spaceDialog.open}>
        <LazyCreateSpaceDialog defaultParentId={spaceDialog.defaultParentId} editingSpace={spaceDialog.editingSpace} onOpenChange={setSpaceDialogOpen} open={spaceDialog.open} spaces={spaces} />
      </LazyDialogGate>
      <LazyDialogGate onOpenChange={(next) => { if (!next) closeSpaceSchemaDialog(); }} onResetLazy={spaceEntitySchemaDialogLoader.reset} open={spaceSchemaDialog.open && Boolean(activeSchemaSpace)}>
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
      <LazyDialogGate onOpenChange={setSavedViewDialogOpen} onResetLazy={savedViewCreateDialogLoader.reset} open={savedViewDialogOpen}>
        <LazySavedViewCreateDialog
          existingCount={savedViewsCount}
          initialDraft={savedViewDialogDraft}
          onOpenChange={setSavedViewDialogOpen}
          open={savedViewDialogOpen}
          spaces={spaces}
        />
      </LazyDialogGate>
      <LazyDialogGate onOpenChange={setGardenDialogOpen} onResetLazy={digitalGardenDialogLoader.reset} open={gardenDialog.open}>
        <LazyDigitalGardenDialog onOpenChange={setGardenDialogOpen} open={gardenDialog.open} presetSource={gardenDialog.presetSource} />
      </LazyDialogGate>
      <LazyDialogGate onOpenChange={setShortcutsOpen} onResetLazy={globalShortcutsDrawerLoader.reset} open={shortcutsOpen}>
        <LazyGlobalShortcutsDrawer onOpenChange={setShortcutsOpen} open={shortcutsOpen} />
      </LazyDialogGate>
      <LazyDialogGate onOpenChange={(next) => { if (!next) openDispatchAdeDialog(null); }} onResetLazy={dispatchAdeDialogLoader.reset} open={dispatchDialogTarget !== null}>
        <LazyDispatchAdeDialog onClose={() => openDispatchAdeDialog(null)} target={dispatchDialogTarget} />
      </LazyDialogGate>
      <LazyDialogGate onOpenChange={setBriefingsDialogOpen} onResetLazy={briefingsDialogLoader.reset} open={briefingsDialogOpen}>
        <LazyBriefingsDialog onOpenChange={setBriefingsDialogOpen} open={briefingsDialogOpen} />
      </LazyDialogGate>
      <LazyDialogGate onOpenChange={(next) => { if (!next) closeContextPackExport(); }} onResetLazy={contextPackExportDialogLoader.reset} open={contextPackExportDraft !== null}>
        <LazyContextPackExportDialog open={contextPackExportDraft !== null} />
      </LazyDialogGate>
      <OnboardingModalDialog anchor={anchor} paperSepia={paperSepia} />
      <LazyDialogGate onOpenChange={setSettingsModalOpen} onResetLazy={settingsModalLoader.reset} open={settingsModalOpen}>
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
