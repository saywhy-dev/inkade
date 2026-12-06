import { InkadeI18nProvider, useInkadeTranslation } from "@inkade/i18n";
import { InkadeAppearanceBoundary } from "@inkade/ui/appearance";
import {
  Button,
  cn,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
  ToastProvider,
} from "@inkade/ui/primitives";
import {
  BookmarkCheckIcon,
  HighlighterIcon,
  PanelRightOpenIcon,
  SettingsIcon,
  TranslateIcon,
} from "@inkade/ui/icons";
import { useCallback } from "react";
import { createRoot } from "react-dom/client";
import { openClipperSidePanel } from "../shared/webext.ts";
import { PopupClipForm } from "./popup/PopupClipForm.tsx";
import { PopupHighlightForm } from "./popup/PopupHighlightForm.tsx";
import { PopupNoticeCards } from "./popup/PopupNoticeCards.tsx";
import { usePopupController } from "./popup/usePopupController.ts";
import { ClipperShellHeader } from "./shared/ClipperShellHeader.tsx";
import { OfflineDeadLetterCard } from "./shared/OfflineDeadLetterCard.tsx";
import {
  launchClipperPairingFlow,
  openClipperOptionsPage,
  openDocInInkadeTab,
} from "./shared/clipper-ui-helpers.ts";
import { useClipperToastBridge } from "./shared/useClipperToastBridge.ts";
import { useOfflineDeadLetterActions } from "./shared/useOfflineDeadLetterActions.ts";
import { usePopupStore } from "./stores/popup-store.ts";
import { useClipperSettingsStore } from "./stores/settings-store.ts";

function PopupView() {
  const { t } = useInkadeTranslation();
  const settings = useClipperSettingsStore((s) => s.settings);
  const settingsLoaded = useClipperSettingsStore((s) => s.settingsLoaded);
  const offlineCount = useClipperSettingsStore((s) => s.offlineCount);
  const deadLetterItems = useClipperSettingsStore((s) => s.deadLetterItems);

  const store = usePopupStore();
  const controller = usePopupController();
  const deadLetterActions = useOfflineDeadLetterActions({
    serverUrl: settings.serverUrl,
    token: settings.token,
    isConfigured: controller.isConfigured,
    onStatus: (status) => store.patch({ status }),
  });
  const clearStatus = useCallback(() => store.patch({ status: null }), [store]);
  const openDoc = useCallback((docId: string) => openDocInInkadeTab(settings, docId), [settings]);
  const { toastActive } = useClipperToastBridge({
    status: store.status,
    onClear: clearStatus,
    onOpenDoc: openDoc,
  });

  return (
    <InkadeAppearanceBoundary
      iconPackPreference={settings.iconPackPreference}
      skinId={settings.uiSkinId}
    >
      <ToastProvider
        className="top-1.5 bottom-auto start-3 end-3 w-auto"
        rootStyle={{ top: 0, bottom: "auto" }}
      >
        <div
          className={cn(
            "popup-shell transition-[margin-top] duration-[var(--duration-quick)]",
            toastActive && "mt-[96px] max-h-[min(494px,calc(100dvh-96px))]",
          )}
        >
        <ClipperShellHeader
          actions={
            <>
              <Button
                aria-label={t("clipper.openSidePanel")}
                onClick={() => void openClipperSidePanel(store.activeTab ?? undefined)}
                size="icon-xs"
                title={t("clipper.openSidePanel")}
                variant="outline"
              >
                <PanelRightOpenIcon className="size-3.5" />
              </Button>
              <Button
                aria-label={t("clipper.toggleLanguage")}
                onClick={() => void controller.handleToggleLocale()}
                size="icon-xs"
                title={t("clipper.toggleLanguage")}
                variant="outline"
              >
                <TranslateIcon className="size-3.5" />
              </Button>
              <Button
                aria-label={t("clipper.openOptions")}
                onClick={() => openClipperOptionsPage()}
                size="icon-xs"
                title={t("clipper.openOptions")}
                variant="outline"
              >
                <SettingsIcon className="size-3.5" />
              </Button>
            </>
          }
          connectionBadge={{
            connected: store.connection.status === "connected",
            connecting: store.connection.status === "connecting",
          }}
          deadLetterCount={deadLetterItems.length}
          flushingOffline={store.flushingOffline}
          isConfigured={controller.isConfigured}
          offlineCount={offlineCount}
          onFlushOffline={() => void controller.handleFlushOffline()}
          onOpenDeadLetter={() => openClipperOptionsPage("system")}
        />

        <ScrollArea
          className="h-auto min-h-0 w-full flex-initial"
          lockAxis="x"
          overscrollContain
          viewportClassName="max-h-full"
        >
          <div className="flex flex-col gap-2.5 px-[14px] pt-2.5 pb-[14px]">
        <OfflineDeadLetterCard
          busyId={deadLetterActions.busyId}
          copiedId={deadLetterActions.copiedId}
          isConfigured={controller.isConfigured}
          items={deadLetterItems}
          onCopyMarkdown={(item) => void deadLetterActions.handleCopyDeadLetterMarkdown(item)}
          onDiscard={(id) => void deadLetterActions.handleDiscardDeadLetter(id)}
          onRetry={(id) => void deadLetterActions.handleRetryDeadLetter(id)}
        />

        <PopupNoticeCards
          activeTabUrl={store.activeTab?.url}
          connection={store.connection}
          existingDocId={store.existingLookup?.found ? store.existingLookup.document?.id : undefined}
          existingDocTitle={
            store.existingLookup?.found ? store.existingLookup.document?.title : undefined
          }
          existingHighlightsCount={store.existingLookup?.highlights.length ?? 0}
          extraction={store.extraction}
          hasActiveTab={Boolean(store.activeTab)}
          isConfigured={controller.isConfigured}
          missingHostPermission={store.missingHostPermission}
          onGrantHostPerm={() => void controller.handleGrantOriginPermission()}
          onOneClickPair={() =>
            void launchClipperPairingFlow({
              serverUrl: settings.serverUrl,
              webAppUrl: settings.webAppUrl,
              probeLocal: true,
            })
          }
          onOpenDoc={(docId) => openDocInInkadeTab(settings, docId)}
          onOpenOptions={openClipperOptionsPage}
          onRetryConnect={() => void controller.connectToServer(settings)}
          onRetryExtract={() => {
            if (store.activeTab) {
              void controller.extractFromTab(store.activeTab, store.templates, settings.defaultTags);
            }
          }}
          settingsLoaded={settingsLoaded}
        />

        {store.extraction.status === "ready" ? (
          <>
            {store.selection && store.selection.quote.trim().length >= 2 ? (
              <SegmentedControl className="grid w-full grid-cols-2" size="sm">
                <SegmentedControlItem
                  className="w-full justify-center text-xs"
                  onClick={() => store.setField("activeMode", "clip")}
                  pressed={store.activeMode === "clip"}
                >
                  <BookmarkCheckIcon className="size-3.5" />
                  <span>{t("clipper.modeClipPage")}</span>
                </SegmentedControlItem>
                <SegmentedControlItem
                  className="w-full justify-center text-xs"
                  onClick={() => store.setField("activeMode", "highlight")}
                  pressed={store.activeMode === "highlight"}
                >
                  <HighlighterIcon className="size-3.5" />
                  <span>{t("clipper.modeSelectionHighlight")}</span>
                </SegmentedControlItem>
              </SegmentedControl>
            ) : null}

            {store.activeMode === "clip" ? (
              <PopupClipForm
                draftRestored={controller.draftRestored}
                isConfigured={controller.isConfigured}
                onClipPage={(action) => void controller.handleClipPage(action)}
                onMarkEdited={controller.markUserEdited}
                onRunAiEnrich={() => void controller.handleRunAiEnrich()}
                onSelectTemplate={controller.handleSelectTemplate}
                onTriggerTabUi={(msgType) => void controller.handleTriggerTabUi(msgType)}
                tagsInputRef={controller.tagsInputRef}
              />
            ) : (
              <PopupHighlightForm
                isConfigured={controller.isConfigured}
                onClipSelectionOnly={() => void controller.handleClipSelectionOnly()}
                onSyncHighlight={() => void controller.handleSyncHighlight()}
              />
            )}
          </>
        ) : null}
          </div>
        </ScrollArea>
        </div>
      </ToastProvider>
    </InkadeAppearanceBoundary>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <InkadeI18nProvider>
      <PopupView />
    </InkadeI18nProvider>,
  );
}
