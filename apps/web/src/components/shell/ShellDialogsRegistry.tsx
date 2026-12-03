import type { DocumentId, DocumentKind, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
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
} from "@inkade/ui";
import type React from "react";
import type { SettingsSectionId } from "../../pages/settings/types.ts";
import { CreateDocumentDialog } from "../CreateDocumentDialog.tsx";
import { CreateSpaceDialog } from "../CreateSpaceDialog.tsx";
import { DigitalGardenDialog, type DigitalGardenPresetSource } from "../DigitalGardenDialog.tsx";
import { GlobalCommandPalette } from "../GlobalCommandPalette.tsx";
import { GlobalShortcutsDialog } from "../GlobalShortcutsDialog.tsx";
import { OnboardingGuideCard } from "../OnboardingGuideCard.tsx";
import { QuickCaptureDrawer, type QuickCapturePrefill } from "../QuickCaptureDrawer.tsx";
import { SavedViewCreateDialog } from "../SavedViewCreateDialog.tsx";
import { SettingsModal } from "../SettingsModal.tsx";

export interface ShellDialogsRegistryProps {
  readonly effectiveTheme: "light" | "dark";
  readonly spaces: readonly Space[];
  readonly savedViewsCount: number;
  readonly commandOpen: boolean;
  readonly onCommandOpenChange: (open: boolean) => void;
  readonly quickCaptureOpen: boolean;
  readonly quickCapturePrefill: QuickCapturePrefill | null;
  readonly onQuickCaptureOpenChange: (open: boolean) => void;
  readonly newDocDialog: {
    readonly open: boolean;
    readonly spaceId?: SpaceId | undefined;
    readonly kind?: DocumentKind | undefined;
  };
  readonly onNewDocDialogOpenChange: (open: boolean) => void;
  readonly spaceDialog: {
    readonly open: boolean;
    readonly editingSpace?: Space | null | undefined;
    readonly defaultParentId?: SpaceId | null | undefined;
  };
  readonly onSpaceDialogOpenChange: (open: boolean) => void;
  readonly savedViewDialogOpen: boolean;
  readonly onSavedViewDialogOpenChange: (open: boolean) => void;
  readonly gardenDialog: {
    readonly open: boolean;
    readonly presetSource?: DigitalGardenPresetSource | null | undefined;
  };
  readonly onGardenDialogOpenChange: (open: boolean) => void;
  readonly shortcutsOpen: boolean;
  readonly onShortcutsOpenChange: (open: boolean) => void;
  readonly onboardingOpen: boolean;
  readonly onOnboardingOpenChange: (open: boolean) => void;
  readonly settingsModalOpen: boolean;
  readonly settingsModalSection: SettingsSectionId;
  readonly onSettingsModalOpenChange: (open: boolean) => void;
  readonly blockerBlocked: boolean;
  readonly leavingSavePending: boolean;
  readonly unsavedConfirmMessage?: string | undefined;
  readonly hasSaveAndLeave: boolean;
  readonly onKeepEditing: () => void;
  readonly onDiscardAndLeave: () => void;
  readonly onSaveAndLeave: () => void;
  readonly onOpenNewDocument: () => void;
  readonly onOpenAskDrawer: () => void;
  readonly onOpenQuickCapture: () => void;
  readonly onToggleTheme: () => void;
  readonly onOpenSettings: (section?: SettingsSectionId) => void;
  readonly onNavigateDocument: (docId: DocumentId) => void;
  readonly onNavigateRoute: (to: string) => void;
}

export function ShellDialogsRegistry({
  effectiveTheme,
  spaces,
  savedViewsCount,
  commandOpen,
  onCommandOpenChange,
  quickCaptureOpen,
  quickCapturePrefill,
  onQuickCaptureOpenChange,
  newDocDialog,
  onNewDocDialogOpenChange,
  spaceDialog,
  onSpaceDialogOpenChange,
  savedViewDialogOpen,
  onSavedViewDialogOpenChange,
  gardenDialog,
  onGardenDialogOpenChange,
  shortcutsOpen,
  onShortcutsOpenChange,
  onboardingOpen,
  onOnboardingOpenChange,
  settingsModalOpen,
  settingsModalSection,
  onSettingsModalOpenChange,
  blockerBlocked,
  leavingSavePending,
  unsavedConfirmMessage,
  hasSaveAndLeave,
  onKeepEditing,
  onDiscardAndLeave,
  onSaveAndLeave,
  onOpenNewDocument,
  onOpenAskDrawer,
  onOpenQuickCapture,
  onToggleTheme,
  onOpenSettings,
  onNavigateDocument,
  onNavigateRoute,
}: ShellDialogsRegistryProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <>
      <GlobalCommandPalette
        effectiveTheme={effectiveTheme}
        onNewDocument={onOpenNewDocument}
        onOpenAskDrawer={onOpenAskDrawer}
        onOpenChange={onCommandOpenChange}
        onQuickCapture={onOpenQuickCapture}
        onToggleTheme={onToggleTheme}
        open={commandOpen}
      />
      <QuickCaptureDrawer
        onOpenChange={onQuickCaptureOpenChange}
        open={quickCaptureOpen}
        prefill={quickCapturePrefill}
        spaces={spaces}
      />
      <CreateDocumentDialog
        defaultKind={newDocDialog.kind}
        defaultSpaceId={newDocDialog.spaceId}
        onCreated={(created) => onNavigateDocument(created.id)}
        onOpenChange={onNewDocDialogOpenChange}
        open={newDocDialog.open}
        spaces={spaces}
      />
      <CreateSpaceDialog
        defaultParentId={spaceDialog.defaultParentId}
        editingSpace={spaceDialog.editingSpace}
        onOpenChange={onSpaceDialogOpenChange}
        open={spaceDialog.open}
        spaces={spaces}
      />
      <SavedViewCreateDialog
        existingCount={savedViewsCount}
        onOpenChange={onSavedViewDialogOpenChange}
        open={savedViewDialogOpen}
        spaces={spaces}
      />
      <DigitalGardenDialog
        onOpenChange={onGardenDialogOpenChange}
        open={gardenDialog.open}
        presetSource={gardenDialog.presetSource}
      />
      <GlobalShortcutsDialog onOpenChange={onShortcutsOpenChange} open={shortcutsOpen} />
      <Dialog onOpenChange={onOnboardingOpenChange} open={onboardingOpen}>
        <DialogPopup className="max-w-2xl p-0" showCloseButton={false}>
          <DialogTitle className="sr-only">{t("library.onboarding.title")}</DialogTitle>
          <DialogDescription className="sr-only">{t("library.onboarding.subtitle")}</DialogDescription>
          <OnboardingGuideCard
            className="border-0 shadow-none"
            forceVisible
            onAfterDismiss={() => onOnboardingOpenChange(false)}
            onNavigate={(to) => {
              onOnboardingOpenChange(false);
              onNavigateRoute(to);
            }}
            onOpenCommandPalette={() => {
              onOnboardingOpenChange(false);
              onCommandOpenChange(true);
            }}
            onOpenSettings={() => {
              onOnboardingOpenChange(false);
              onOpenSettings("appearance");
            }}
            variant="card"
          />
        </DialogPopup>
      </Dialog>
      <SettingsModal
        initialSection={settingsModalSection}
        onOpenChange={onSettingsModalOpenChange}
        open={settingsModalOpen}
      />
      <AlertDialog
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !leavingSavePending) {
            onKeepEditing();
          }
        }}
        open={blockerBlocked}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("document.unsavedDialogTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {unsavedConfirmMessage || t("document.unsavedConfirmMessage")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              disabled={leavingSavePending}
              onClick={onKeepEditing}
              variant="outline"
            >
              {t("document.unsavedActionKeepEditing")}
            </Button>
            <Button
              disabled={leavingSavePending}
              onClick={onDiscardAndLeave}
              variant="destructive-outline"
            >
              {t("document.unsavedActionDiscard")}
            </Button>
            {hasSaveAndLeave ? (
              <Button loading={leavingSavePending} onClick={onSaveAndLeave}>
                {t("document.unsavedActionSaveAndLeave")}
              </Button>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
