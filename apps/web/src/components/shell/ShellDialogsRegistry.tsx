import { isDocumentSavedView } from "@inkade/core";
import { detectTauriRuntime } from "@inkade/desktop/bridge";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSavedViews, useInkadeSpaces } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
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
} from "@inkade/ui";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { useAppNavigation } from "../../features/shell/navigation.ts";
import { useThemePreference } from "../../features/shell/preferences-store.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { getEffectiveServerBaseUrl } from "../../lib/api.ts";
import {
  applyRemoteDesktopConnection,
  readDesktopDataDirPreference,
  readDesktopModePreference,
} from "../../lib/desktop-runtime.ts";
import { SettingsModal } from "../SettingsModal.tsx";

const LazyGlobalCommandPalette = lazy(() =>
  import("../GlobalCommandPalette.tsx").then((mod) => ({ default: mod.GlobalCommandPalette })),
);
const LazyQuickCaptureDrawer = lazy(() =>
  import("../QuickCaptureDrawer.tsx").then((mod) => ({ default: mod.QuickCaptureDrawer })),
);
const LazyCreateSpaceDialog = lazy(() =>
  import("../CreateSpaceDialog.tsx").then((mod) => ({ default: mod.CreateSpaceDialog })),
);
const LazySavedViewCreateDialog = lazy(() =>
  import("../SavedViewCreateDialog.tsx").then((mod) => ({ default: mod.SavedViewCreateDialog })),
);
const LazyDigitalGardenDialog = lazy(() =>
  import("../DigitalGardenDialog.tsx").then((mod) => ({ default: mod.DigitalGardenDialog })),
);
const LazyGlobalShortcutsDialog = lazy(() =>
  import("../GlobalShortcutsDialog.tsx").then((mod) => ({ default: mod.GlobalShortcutsDialog })),
);
const LazyOnboardingGuideCard = lazy(() =>
  import("../OnboardingGuideCard.tsx").then((mod) => ({ default: mod.OnboardingGuideCard })),
);
const LazyDesktopModeOnboarding = lazy(() =>
  import("../../features/desktop/DesktopModeOnboarding.tsx").then((mod) => ({
    default: mod.DesktopModeOnboarding,
  })),
);
const LazyDispatchAdeDialog = lazy(() =>
  import("../../features/shell/DispatchAdeDialog.tsx").then((mod) => ({
    default: mod.DispatchAdeDialog,
  })),
);

function LazyDialogGate({
  open,
  children,
}: {
  readonly open: boolean;
  readonly children: React.ReactNode;
}): React.ReactElement | null {
  const [hasOpened, setHasOpened] = useState(open);
  useEffect(() => {
    if (open) {
      setHasOpened(true);
    }
  }, [open]);
  if (!hasOpened && !open) {
    return null;
  }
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
}

export function ShellDialogsRegistry({
  unsavedBlocker,
}: ShellDialogsRegistryProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const isTauriDesktop = useMemo(() => detectTauriRuntime() !== null, []);
  const navigate = useNavigate();
  const navigation = useAppNavigation();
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
  const savedViewDialogOpen = useWorkspaceShellStore((s) => s.savedViewDialogOpen);
  const setSavedViewDialogOpen = useWorkspaceShellStore((s) => s.setSavedViewDialogOpen);
  const gardenDialog = useWorkspaceShellStore((s) => s.gardenDialog);
  const setGardenDialogOpen = useWorkspaceShellStore((s) => s.setGardenDialogOpen);
  const shortcutsOpen = useWorkspaceShellStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useWorkspaceShellStore((s) => s.setShortcutsOpen);
  const onboardingOpen = useWorkspaceShellStore((s) => s.onboardingOpen);
  const setOnboardingOpen = useWorkspaceShellStore((s) => s.setOnboardingOpen);
  const settingsModalOpen = useWorkspaceShellStore((s) => s.settingsModalOpen);
  const settingsModalSection = useWorkspaceShellStore((s) => s.settingsModalSection);
  const setSettingsModalOpen = useWorkspaceShellStore((s) => s.setSettingsModalOpen);
  const openSettingsModal = useWorkspaceShellStore((s) => s.openSettingsModal);
  const dispatchDialogTarget = useWorkspaceShellStore((s) => s.dispatchDialogTarget);
  const openDispatchAdeDialog = useWorkspaceShellStore((s) => s.openDispatchAdeDialog);
  const setMobileNavOpen = useWorkspaceShellStore((s) => s.setMobileNavOpen);
  const setActiveRightRail = useWorkspaceShellStore((s) => s.setActiveRightRail);

  const spacesQuery = useInkadeSpaces();
  const savedViewsQuery = useInkadeSavedViews();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const savedViewsCount = useMemo(
    () => (savedViewsQuery.data ?? []).filter(isDocumentSavedView).length,
    [savedViewsQuery.data],
  );

  const handleOpenAskDrawer = (): void => {
    if (!isDesktop) {
      setMobileNavOpen(false);
      setQuickCaptureOpen(false);
    }
    setActiveRightRail("ask");
  };

  return (
    <>
      <LazyDialogGate open={commandOpen}>
        <LazyGlobalCommandPalette
          effectiveTheme={effectiveTheme}
          onNewDocument={() => navigation.openNewDocument?.()}
          onOpenAskDrawer={handleOpenAskDrawer}
          onOpenChange={setCommandOpen}
          onQuickCapture={() => openQuickCapture()}
          onToggleTheme={toggleLightDark}
          open={commandOpen}
        />
      </LazyDialogGate>

      <LazyDialogGate open={quickCaptureOpen}>
        <LazyQuickCaptureDrawer
          onOpenChange={setQuickCaptureOpen}
          open={quickCaptureOpen}
          prefill={quickCapturePrefill}
          spaces={spaces}
        />
      </LazyDialogGate>

      <LazyDialogGate open={spaceDialog.open}>
        <LazyCreateSpaceDialog
          defaultParentId={spaceDialog.defaultParentId}
          editingSpace={spaceDialog.editingSpace}
          onOpenChange={setSpaceDialogOpen}
          open={spaceDialog.open}
          spaces={spaces}
        />
      </LazyDialogGate>

      <LazyDialogGate open={savedViewDialogOpen}>
        <LazySavedViewCreateDialog
          existingCount={savedViewsCount}
          onOpenChange={setSavedViewDialogOpen}
          open={savedViewDialogOpen}
          spaces={spaces}
        />
      </LazyDialogGate>

      <LazyDialogGate open={gardenDialog.open}>
        <LazyDigitalGardenDialog
          onOpenChange={setGardenDialogOpen}
          open={gardenDialog.open}
          presetSource={gardenDialog.presetSource}
        />
      </LazyDialogGate>

      <LazyDialogGate open={shortcutsOpen}>
        <LazyGlobalShortcutsDialog onOpenChange={setShortcutsOpen} open={shortcutsOpen} />
      </LazyDialogGate>

      <LazyDialogGate open={dispatchDialogTarget !== null}>
        <LazyDispatchAdeDialog
          onClose={() => openDispatchAdeDialog(null)}
          target={dispatchDialogTarget}
        />
      </LazyDialogGate>

      <Dialog onOpenChange={setOnboardingOpen} open={onboardingOpen}>
        <DialogPopup className="max-w-2xl p-0" showCloseButton={false}>
          <DialogTitle className="sr-only">{t("library.onboarding.title")}</DialogTitle>
          <DialogDescription className="sr-only">{t("library.onboarding.subtitle")}</DialogDescription>
          <LazyDialogGate open={onboardingOpen}>
            <LazyOnboardingGuideCard
              className="border-0 shadow-none"
              forceVisible
              onAfterDismiss={() => setOnboardingOpen(false)}
              onNavigate={(to) => {
                setOnboardingOpen(false);
                if (to === "/daily") {
                  void navigate({ to: "/daily" });
                } else {
                  void navigate({ to: "/library" });
                }
              }}
              onOpenCommandPalette={() => {
                setOnboardingOpen(false);
                setCommandOpen(true);
              }}
              onOpenSettings={() => {
                setOnboardingOpen(false);
                openSettingsModal("appearance");
              }}
              variant="card"
            />
            {isTauriDesktop ? (
              <div className="border-t border-border/70 p-4">
                <LazyDesktopModeOnboarding
                  initialDataDir={readDesktopDataDirPreference() ?? ""}
                  initialMode={readDesktopModePreference() ?? "local"}
                  initialRemoteUrl={
                    /^https?:\/\//i.test(getEffectiveServerBaseUrl())
                      ? getEffectiveServerBaseUrl()
                      : ""
                  }
                  onConnectedRemote={async (remoteUrl) => {
                    applyRemoteDesktopConnection(remoteUrl);
                    await queryClient.invalidateQueries();
                    setOnboardingOpen(false);
                  }}
                  onLocalStarted={async () => {
                    await queryClient.invalidateQueries();
                    setOnboardingOpen(false);
                  }}
                />
              </div>
            ) : null}
          </LazyDialogGate>
        </DialogPopup>
      </Dialog>

      <SettingsModal
        initialSection={settingsModalSection}
        onOpenChange={setSettingsModalOpen}
        open={settingsModalOpen}
      />

      <AlertDialog
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !unsavedBlocker.leavingSavePending) {
            unsavedBlocker.onKeepEditing();
          }
        }}
        open={unsavedBlocker.blocked}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("document.unsavedDialogTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {unsavedBlocker.confirmMessage || t("document.unsavedConfirmMessage")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              disabled={unsavedBlocker.leavingSavePending}
              onClick={unsavedBlocker.onKeepEditing}
              variant="outline"
            >
              {t("document.unsavedActionKeepEditing")}
            </Button>
            <Button
              disabled={unsavedBlocker.leavingSavePending}
              onClick={unsavedBlocker.onDiscardAndLeave}
              variant="destructive-outline"
            >
              {t("document.unsavedActionDiscard")}
            </Button>
            {unsavedBlocker.hasSaveAndLeave ? (
              <Button loading={unsavedBlocker.leavingSavePending} onClick={unsavedBlocker.onSaveAndLeave}>
                {t("document.unsavedActionSaveAndLeave")}
              </Button>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
