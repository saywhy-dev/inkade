import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Card,
  Drawer,
  DrawerDescription,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  ScrollArea,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
} from "@inkade/ui/primitives";
import { PlugIcon, RefreshIcon, SettingsIcon } from "@inkade/ui/icons";
import { OutboundConfirmDialog } from "./popup/OutboundConfirmDialog.tsx";
import { ClipperShellHeader } from "./shared/ClipperShellHeader.tsx";
import { OfflineDeadLetterCard } from "./shared/OfflineDeadLetterCard.tsx";
import {
  launchClipperPairingFlow,
  openClipperOptionsPage,
  openDocInInkadeTab,
} from "./shared/clipper-ui-helpers.ts";
import { SidePanelAdeTab } from "./sidepanel/SidePanelAdeTab.tsx";
import { SidePanelCaptureTab } from "./sidepanel/SidePanelCaptureTab.tsx";
import { SidePanelRelatedTab } from "./sidepanel/SidePanelRelatedTab.tsx";
import { useSidePanelController } from "./sidepanel/useSidePanelController.ts";
import { ClipperPageFrame, mountClipperPage, useClipperCaptureShell } from "./shared/clipper-page-bootstrap.tsx";
import { useSidePanelStore } from "./stores/sidepanel-store.ts";

function SidePanelView() {
  const { t } = useInkadeTranslation();
  const store = useSidePanelStore();
  const controller = useSidePanelController();
  const { settings, settingsLoaded, offlineCount, deadLetterItems, deadLetterActions } =
    useClipperCaptureShell(store, controller.isConfigured);

  const activeMainTab = store.sectionTab === "related" ? "related" : "capture";
  const isHandoffOpen = controller.handoffOpen || store.sectionTab === "ade";

  return (
    <ClipperPageFrame
      iconPackPreference={settings.iconPackPreference}
      skinId={settings.uiSkinId}
    >
        <div className="sidepanel-shell">
          <ClipperShellHeader
            actions={
              <>
                <Button
                  aria-label={t("common.refresh")}
                  disabled={store.refreshing}
                  onClick={() => void controller.refreshContext()}
                  size="icon-xs"
                  title={t("common.refresh")}
                  variant="outline"
                >
                  <RefreshIcon className="size-3.5" />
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
              connected: store.connectionStatus === "connected",
              connecting: store.connectionStatus === "connecting",
            }}
            connectionDetail={
              controller.isConfigured && store.connectionStatus === "error"
                ? {
                    error: store.connectionError,
                    onOpenOptions: () => openClipperOptionsPage("connection"),
                    onRetryConnect: () => void controller.refreshContext(),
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

          <ScrollArea className="min-h-0 flex-1" lockAxis="x" overscrollContain>
            <div className="flex flex-col gap-2.5 px-[14px] pt-2.5 pb-5">
        <OfflineDeadLetterCard
          busyId={deadLetterActions.busyId}
          copiedId={deadLetterActions.copiedId}
          isConfigured={controller.isConfigured}
          items={deadLetterItems}
          onCopyMarkdown={(item) => void deadLetterActions.handleCopyDeadLetterMarkdown(item)}
          onDiscard={(id) => void deadLetterActions.handleDiscardDeadLetter(id)}
          onRetry={(id) => void deadLetterActions.handleRetryDeadLetter(id)}
        />

        {settingsLoaded && !controller.isConfigured ? (
          <Card className="gap-2 rounded-lg px-3 py-3">
            <strong className="text-[13px] font-semibold text-foreground">
              {t("clipper.setupPromptTitle")}
            </strong>
            <span className="text-xs text-muted-foreground">{t("clipper.setupPromptDesc")}</span>
            <div className="flex items-center gap-2">
              <Button
                className="flex-1"
                onClick={() =>
                  void launchClipperPairingFlow({
                    serverUrl: settings.serverUrl,
                    webAppUrl: settings.webAppUrl,
                    probeLocal: true,
                  })
                }
                size="sm"
              >
                <PlugIcon className="size-3.5" />
                <span>{t("clipper.oneClickPairBtn")}</span>
              </Button>
              <Button
                onClick={() => openClipperOptionsPage("connection")}
                size="sm"
                variant="outline"
              >
                <SettingsIcon className="size-3.5" />
                <span>{t("clipper.openSettingsBtn")}</span>
              </Button>
            </div>
          </Card>
        ) : null}

        <Tabs
          className="gap-2.5"
          onValueChange={(value: unknown) => {
            if (value === "capture" || value === "related") {
              controller.flushAllPendingNotes();
              store.setField("sectionTab", value);
            }
          }}
          value={activeMainTab}
        >
          <TabsList className="w-full" variant="default">
            <TabsTab className="flex-1 text-xs" value="capture">
              {t("clipper.sidePanelTabCapture")}
            </TabsTab>
            <TabsTab className="flex-1 text-xs" value="related">
              {t("clipper.sidePanelTabRelated")}
            </TabsTab>
          </TabsList>

          <TabsPanel className="flex flex-col gap-2.5" value="capture">
            <SidePanelCaptureTab
              isConfigured={controller.isConfigured}
              noteSaveErrors={controller.noteSaveErrors}
              onAppendDailyChange={controller.updateAppendDailyDraft}
              onDeleteHighlight={(hl) => void controller.handleDeleteHighlightWithUndo(hl)}
              onFlushNoteNow={controller.flushHighlightNoteNow}
              onLocateHighlight={(id) => void controller.handleLocateHighlight(id)}
              onNoteChange={controller.handleNoteInputChange}
              onOpenDoc={(docId) => openDocInInkadeTab(settings, docId)}
              onOpenHandoff={controller.openHandoff}
              onOpenOptions={openClipperOptionsPage}
              onQuickClip={() => void controller.handleQuickClip()}
              onQuickCreateHighlight={() => void controller.handleQuickCreateHighlight()}
              onRetryConnect={() => void controller.refreshContext()}
              onSaveClipMeta={(tags) => void controller.handleSaveClipMeta(tags)}
              onSelectionColorChange={controller.updateSelectionColorDraft}
              onSelectionNoteChange={controller.updateSelectionNoteDraft}
              onSpaceChange={controller.updateSpaceDraft}
              onTagsDraftChange={controller.updateTagsDraft}
              onTitleDraftChange={controller.updateTitleDraft}
              onUndoDeleteHighlight={() => void controller.handleUndoDeleteHighlight()}
              onUpdateHighlightColor={(id, color) => void controller.handleUpdateHighlight(id, { color })}
              switching={controller.switching}
            />
          </TabsPanel>

          <TabsPanel className="flex flex-col gap-2.5" value="related">
            <SidePanelRelatedTab
              isConfigured={controller.isConfigured}
              onAppendDaily={(hit) => void controller.handleAppendRelatedToDaily(hit)}
              onCiteInAde={controller.handleCiteRelatedInAde}
              onOpenDoc={(docId) => openDocInInkadeTab(settings, docId)}
              onSearchSubmit={(query) =>
                void controller.loadRelatedForQuery(
                  query,
                  settings,
                  store.lookup?.document?.id,
                  store.relatedScope,
                )
              }
            />
          </TabsPanel>
        </Tabs>
            </div>
          </ScrollArea>
        </div>

        <Drawer
          onOpenChange={(next) => {
            if (!next) controller.closeHandoff();
          }}
          open={isHandoffOpen}
          side="bottom"
        >
          <DrawerPopup className="max-h-[88dvh]" data-testid="sidepanel-handoff-drawer">
            <DrawerHeader bordered>
              <DrawerTitle className="text-sm">{t("clipper.sidePanelHandoffTitle")}</DrawerTitle>
              <DrawerDescription className="text-xs">
                {t("clipper.sidePanelHandoffDesc")}
              </DrawerDescription>
            </DrawerHeader>
            <DrawerPanel className="px-3 py-3">
              <SidePanelAdeTab
                cancelingBindingId={controller.cancelingBindingId}
                includeFullPage={controller.adeIncludeFullPage}
                isConfigured={controller.isConfigured}
                onCancelBinding={(bindingId) => void controller.handleCancelBinding(bindingId)}
                onCopyContext={() => void controller.handleCopyHandoffContext()}
                onDispatchAde={controller.requestDispatchAde}
                onIncludeFullPageChange={controller.setAdeIncludeFullPage}
                onOpenDoc={(docId) => openDocInInkadeTab(settings, docId)}
              />
            </DrawerPanel>
          </DrawerPopup>
        </Drawer>

        <OutboundConfirmDialog
          busy={store.adeSubmitting}
          onCancel={controller.cancelDispatchConfirm}
          onConfirm={() => void controller.handleDispatchAde()}
          open={controller.confirmPayload !== null}
          payload={controller.confirmPayload}
        />
      </ClipperPageFrame>
  );
}

mountClipperPage(<SidePanelView />);
