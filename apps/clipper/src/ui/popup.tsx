import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui/primitives";
import {
  BookmarkCheckIcon,
  HighlighterIcon,
  PanelRightOpenIcon,
  SettingsIcon,
  TranslateIcon,
} from "@inkade/ui/icons";
import { openClipperSidePanel } from "../shared/webext.ts";
import { PopupClipForm } from "./popup/PopupClipForm.tsx";
import { PopupHighlightForm } from "./popup/PopupHighlightForm.tsx";
import { PopupNoticeCards, type PopupReceiptState } from "./popup/PopupNoticeCards.tsx";
import { usePopupController } from "./popup/usePopupController.ts";
import { ClipperShellHeader } from "./shared/ClipperShellHeader.tsx";
import { OfflineDeadLetterCard } from "./shared/OfflineDeadLetterCard.tsx";
import {
  launchClipperPairingFlow,
  openClipperOptionsPage,
  openDocInInkadeTab,
} from "./shared/clipper-ui-helpers.ts";
import { usePopupStore } from "./stores/popup-store.ts";
import { ClipperPageFrame, mountClipperPage, useClipperCaptureShell } from "./shared/clipper-page-bootstrap.tsx";

function resolvePopupReceipt(params: {
  readonly status:
    | {
        readonly kind: "success" | "error";
        readonly text: string;
        readonly docId?: import("@inkade/core").DocumentId | undefined;
        readonly queuedOffline?: boolean | undefined;
      }
    | null;
  readonly draftRestored: boolean;
  readonly extractionReady: boolean;
  readonly activeSpaceName: string | undefined;
  readonly draftRestoredMessage: string;
}): PopupReceiptState | null {
  const { status, draftRestored, extractionReady, activeSpaceName, draftRestoredMessage } = params;
  if (status) {
    if (status.kind === "error") {
      return { kind: "attention", message: status.text };
    }
    if (status.queuedOffline) {
      return { kind: "queued", message: status.text };
    }
    if (!status.docId) {
      return null;
    }
    return {
      kind: "saved",
      message: status.text,
      docId: status.docId,
      spaceName: activeSpaceName,
    };
  }
  if (draftRestored && extractionReady) {
    return { kind: "draft", message: draftRestoredMessage };
  }
  return null;
}

function PopupView() {
  const { t } = useInkadeTranslation();
  const store = usePopupStore();
  const controller = usePopupController();
  const { settings, settingsLoaded, offlineCount, deadLetterItems, deadLetterActions } =
    useClipperCaptureShell(store, controller.isConfigured, { preserveStatus: true });

  const activeSpaceName = store.spaces.find((s) => s.id === store.spaceId)?.name;
  const receipt = resolvePopupReceipt({
    status: store.status,
    draftRestored: controller.draftRestored,
    extractionReady: store.extraction.status === "ready",
    activeSpaceName,
    draftRestoredMessage: t("clipper.draftRestoredBadge"),
  });

  return (
    <ClipperPageFrame
      iconPackPreference={settings.iconPackPreference}
      skinId={settings.uiSkinId}
      toastClassName="top-1.5 bottom-auto start-3 end-3 w-auto"
      toastRootStyle={{ top: 0, bottom: "auto" }}
    >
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
          connectionDetail={
            controller.isConfigured && store.connection.status === "error"
              ? {
                  error: store.connection.error,
                  authExpired: /401|unauthoriz|token|auth|登录|令牌/i.test(store.connection.error),
                  onOneClickPair: () =>
                    void launchClipperPairingFlow({
                      serverUrl: settings.serverUrl,
                      webAppUrl: settings.webAppUrl,
                      probeLocal: true,
                    }),
                  onOpenOptions: () => openClipperOptionsPage("connection"),
                  onRetryConnect: () => void controller.connectToServer(settings),
                }
              : undefined
          }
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
          scrollbarGutter="auto"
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
          activeTabTitle={store.activeTab?.title}
          activeTabUrl={store.activeTab?.url}
          connection={store.connection}
          existingDocId={store.existingLookup?.found ? store.existingLookup.document?.id : undefined}
          existingDocTitle={
            store.existingLookup?.found ? store.existingLookup.document?.title : undefined
          }
          existingHighlightsCount={store.existingLookup?.comments.length ?? 0}
          extraction={store.extraction}
          hasActiveTab={Boolean(store.activeTab)}
          isConfigured={controller.isConfigured}
          lookupFailed={controller.lookupFailed}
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
          onRetryLookup={() => void controller.retryLookup()}
          receipt={receipt}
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
                onConfirmReplace={controller.handleConfirmReplace}
                onKeepEdits={controller.handleKeepEdits}
                onMarkEdited={controller.markUserEdited}
                onRequestReextract={controller.handleRequestReextract}
                onRunAiEnrich={() => void controller.handleRunAiEnrich()}
                onSelectTemplate={controller.handleSelectTemplate}
                onTriggerTabUi={(msgType) => void controller.handleTriggerTabUi(msgType)}
                pendingReplaceKind={controller.pendingReplaceKind}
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
      </ClipperPageFrame>
  );
}

mountClipperPage(<PopupView />);
