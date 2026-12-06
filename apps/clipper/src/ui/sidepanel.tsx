import { InkadeI18nProvider, useInkadeTranslation } from "@inkade/i18n";
import { InkadeAppearanceBoundary } from "@inkade/ui/appearance";
import {
  Button,
  Card,
  ScrollArea,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
  ToastProvider,
} from "@inkade/ui/primitives";
import { PlugIcon, RefreshIcon, SettingsIcon } from "@inkade/ui/icons";
import { useCallback } from "react";
import { createRoot } from "react-dom/client";
import { ClipperShellHeader } from "./shared/ClipperShellHeader.tsx";
import { OfflineDeadLetterCard } from "./shared/OfflineDeadLetterCard.tsx";
import {
  launchClipperPairingFlow,
  openClipperOptionsPage,
  openDocInInkadeTab,
} from "./shared/clipper-ui-helpers.ts";
import { useClipperToastBridge } from "./shared/useClipperToastBridge.ts";
import { useOfflineDeadLetterActions } from "./shared/useOfflineDeadLetterActions.ts";
import { SidePanelAdeTab } from "./sidepanel/SidePanelAdeTab.tsx";
import { SidePanelCaptureTab } from "./sidepanel/SidePanelCaptureTab.tsx";
import { SidePanelRelatedTab } from "./sidepanel/SidePanelRelatedTab.tsx";
import { useSidePanelController } from "./sidepanel/useSidePanelController.ts";
import { useClipperSettingsStore } from "./stores/settings-store.ts";
import { useSidePanelStore } from "./stores/sidepanel-store.ts";

function SidePanelView() {
  const { t } = useInkadeTranslation();
  const settings = useClipperSettingsStore((s) => s.settings);
  const settingsLoaded = useClipperSettingsStore((s) => s.settingsLoaded);
  const offlineCount = useClipperSettingsStore((s) => s.offlineCount);
  const deadLetterItems = useClipperSettingsStore((s) => s.deadLetterItems);

  const store = useSidePanelStore();
  const controller = useSidePanelController();
  const deadLetterActions = useOfflineDeadLetterActions({
    serverUrl: settings.serverUrl,
    token: settings.token,
    isConfigured: controller.isConfigured,
    onStatus: (status) => store.patch({ status }),
  });
  const clearStatus = useCallback(() => store.patch({ status: null }), [store]);
  const openDoc = useCallback((docId: string) => openDocInInkadeTab(settings, docId), [settings]);
  useClipperToastBridge({ status: store.status, onClear: clearStatus, onOpenDoc: openDoc });

  return (
    <InkadeAppearanceBoundary
      iconPackPreference={settings.iconPackPreference}
      skinId={settings.uiSkinId}
    >
      <ToastProvider>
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
            if (value === "capture" || value === "related" || value === "ade") {
              controller.flushAllPendingNotes();
              store.setField("sectionTab", value);
            }
          }}
          value={store.sectionTab}
        >
          <TabsList className="w-full" variant="default">
            <TabsTab className="flex-1 text-xs" value="capture">
              {t("clipper.sidePanelTabCapture")}
            </TabsTab>
            <TabsTab className="flex-1 text-xs" value="related">
              {t("clipper.sidePanelTabRelated")}
            </TabsTab>
            <TabsTab className="flex-1 text-xs" value="ade">
              {t("clipper.sidePanelTabAde")}
            </TabsTab>
          </TabsList>

          <TabsPanel className="flex flex-col gap-2.5" value="capture">
            <SidePanelCaptureTab
              isConfigured={controller.isConfigured}
              onDeleteHighlight={(hl) => void controller.handleDeleteHighlightWithUndo(hl)}
              onFlushNoteNow={controller.flushHighlightNoteNow}
              onLocateHighlight={(id) => void controller.handleLocateHighlight(id)}
              onNoteChange={controller.handleNoteInputChange}
              onOpenDoc={(docId) => openDocInInkadeTab(settings, docId)}
              onOpenOptions={openClipperOptionsPage}
              onQuickClip={() => void controller.handleQuickClip()}
              onQuickCreateHighlight={() => void controller.handleQuickCreateHighlight()}
              onRetryConnect={() => void controller.refreshContext()}
              onSaveClipMeta={(tags) => void controller.handleSaveClipMeta(tags)}
              onUndoDeleteHighlight={() => void controller.handleUndoDeleteHighlight()}
              onUpdateHighlightColor={(id, color) => void controller.handleUpdateHighlight(id, { color })}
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

          <TabsPanel className="flex flex-col gap-2.5" value="ade">
            <SidePanelAdeTab
              isConfigured={controller.isConfigured}
              onDispatchAde={() => void controller.handleDispatchAde()}
              onOpenDoc={(docId) => openDocInInkadeTab(settings, docId)}
            />
          </TabsPanel>
        </Tabs>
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
      <SidePanelView />
    </InkadeI18nProvider>,
  );
}
