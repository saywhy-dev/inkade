import { InkadeI18nProvider, useInkadeTranslation } from "@inkade/i18n";
import { InkadeSkinBoundary } from "@inkade/ui/primitives";
import { Button, SegmentedControl, SegmentedControlItem } from "@inkade/ui/primitives";
import { BookmarkCheckIcon } from "@solar-icons/react/linear/bookmark-check";
import { HighlighterIcon } from "@solar-icons/react/linear/highlighter";
import { PanelRightOpenIcon } from "@solar-icons/react/linear/panel-right-open";
import { SettingsIcon } from "@solar-icons/react/linear/settings";
import { TranslateIcon } from "@solar-icons/react/linear/translate";
import { createRoot } from "react-dom/client";
import { getWebExt, openClipperSidePanel } from "../shared/webext.ts";
import { PopupClipForm } from "./popup/PopupClipForm.tsx";
import { PopupHighlightForm } from "./popup/PopupHighlightForm.tsx";
import { PopupNoticeCards } from "./popup/PopupNoticeCards.tsx";
import { usePopupController } from "./popup/usePopupController.ts";
import { ClipperShellHeader } from "./shared/ClipperShellHeader.tsx";
import { ClipperStatusBanner } from "./shared/ClipperStatusBanner.tsx";
import { OfflineDeadLetterCard } from "./shared/OfflineDeadLetterCard.tsx";
import { launchClipperPairingFlow, openDocInInkadeTab } from "./shared/clipper-ui-helpers.ts";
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

  const openOptionsPage = () => {
    void getWebExt()?.runtime?.openOptionsPage?.();
  };

  return (
    <div className="popup-shell">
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
              onClick={openOptionsPage}
              size="icon-xs"
              title={t("clipper.openOptions")}
              variant="outline"
            >
              <SettingsIcon className="size-3.5" />
            </Button>
          </>
        }
        connectionBadge={{
          connected: store.connected,
          connecting: store.connecting,
        }}
        deadLetterCount={deadLetterItems.length}
        flushingOffline={store.flushingOffline}
        isConfigured={controller.isConfigured}
        offlineCount={offlineCount}
        onFlushOffline={() => void controller.handleFlushOffline()}
        onOpenDeadLetter={openOptionsPage}
      />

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
        connecting={store.connecting}
        connectionError={store.connectionError}
        existingDocId={store.existingLookup?.found ? store.existingLookup.document?.id : undefined}
        existingHighlightsCount={store.existingLookup?.highlights.length ?? 0}
        extractFailed={store.extractFailed}
        extracting={store.extracting}
        hasActiveTab={Boolean(store.activeTab)}
        hasExtracted={Boolean(store.extracted)}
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
        onOpenOptions={openOptionsPage}
        onRetryConnect={() => void controller.connectToServer(settings)}
        onRetryExtract={() => {
          if (store.activeTab) {
            void controller.extractFromTab(store.activeTab, store.templates, settings.defaultTags);
          }
        }}
        settingsLoaded={settingsLoaded}
        tabRestricted={store.tabRestricted}
      />

      {store.extracted ? (
        <>
          {store.selection && store.selection.quote.trim().length >= 2 ? (
            <SegmentedControl className="grid w-full grid-cols-2" size="sm">
              <SegmentedControlItem
                aria-pressed={store.activeMode === "clip"}
                className="w-full justify-center text-xs"
                data-pressed={store.activeMode === "clip" ? "" : undefined}
                onClick={() => store.setField("activeMode", "clip")}
              >
                <BookmarkCheckIcon className="size-3.5" />
                <span>{t("clipper.modeClipPage")}</span>
              </SegmentedControlItem>
              <SegmentedControlItem
                aria-pressed={store.activeMode === "highlight"}
                className="w-full justify-center text-xs"
                data-pressed={store.activeMode === "highlight" ? "" : undefined}
                onClick={() => store.setField("activeMode", "highlight")}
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

      <ClipperStatusBanner
        onOpenDoc={(docId) => openDocInInkadeTab(settings, docId)}
        status={store.status}
      />
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <InkadeI18nProvider>
      <InkadeSkinBoundary>
        <PopupView />
      </InkadeSkinBoundary>
    </InkadeI18nProvider>,
  );
}
