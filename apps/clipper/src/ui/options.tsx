import { useInkadeTranslation } from "@inkade/i18n";
import { ConfirmActionDialog } from "@inkade/ui/composites";
import {
  BlendIcon,
  BotIcon,
  CodeFileIcon,
  GlobeIcon,
  InkadeLogo,
  KeyboardIcon,
  PlugIcon,
  SlidersHorizontalIcon,
} from "@inkade/ui/icons";
import type { InkadeIconPackPreference } from "@inkade/ui/icons";
import type { InkadeSkinId } from "@inkade/ui/primitives";
import { Badge, Button, cn, GlideHighlight, ScrollArea, Skeleton } from "@inkade/ui/primitives";
import type React from "react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ClipperPageFrame, mountClipperPage } from "./shared/clipper-page-bootstrap.tsx";
import { createClipperSdkClient } from "../core/connection.ts";
import { normalizeServerUrl } from "../shared/storage/settings.ts";
import { OptionsAiSection } from "./options/OptionsAiSection.tsx";
import { OptionsAppearanceSection } from "./options/OptionsAppearanceSection.tsx";
import { OptionsCaptureSection } from "./options/OptionsCaptureSection.tsx";
import { ConnectionChangeDialog } from "./options/ConnectionChangeDialog.tsx";
import { OptionsConnectionSection } from "./options/OptionsConnectionSection.tsx";
import { OptionsSitesSection } from "./options/OptionsSitesSection.tsx";
import { OptionsSystemSection } from "./options/OptionsSystemSection.tsx";
import { useOptionsController } from "./options/useOptionsController.ts";

const LazyTemplateManager = lazy(() =>
  import("./templates/TemplateManager.tsx").then((mod) => ({
    default: mod.TemplateManager,
  })),
);

const VALID_SECTIONS = [
  "connection",
  "appearance",
  "capture",
  "sites",
  "ai",
  "templates",
  "system",
] as const;

type OptionsSectionId = (typeof VALID_SECTIONS)[number];

function resolveSectionFromHash(): OptionsSectionId {
  if (typeof window === "undefined") return "connection";
  const hash = window.location.hash.replace(/^#/, "").trim().toLowerCase();
  if ((VALID_SECTIONS as readonly string[]).includes(hash)) {
    return hash as OptionsSectionId;
  }
  const params = new URLSearchParams(window.location.search);
  const sectionParam = params.get("section")?.trim().toLowerCase() ?? "";
  if ((VALID_SECTIONS as readonly string[]).includes(sectionParam)) {
    return sectionParam as OptionsSectionId;
  }
  return "connection";
}

function OptionsView() {
  const { t } = useInkadeTranslation();
  const [activeSection, setActiveSection] = useState<OptionsSectionId>(resolveSectionFromHash);
  const [pendingSection, setPendingSection] = useState<OptionsSectionId | null>(null);
  const [requestedTemplateId, setRequestedTemplateId] = useState<string | null>(null);
  const [previewSkinId, setPreviewSkinId] = useState<InkadeSkinId | null>(null);
  const [previewIconPackPreference, setPreviewIconPackPreference] =
    useState<InkadeIconPackPreference | null>(null);
  const [skinMenuOpen, setSkinMenuOpen] = useState(false);
  const contentViewportRef = useRef<HTMLDivElement | null>(null);

  const controller = useOptionsController();
  const connectionDirty = controller.connectionForm.formState.isDirty;
  const aiDirty = controller.aiForm.formState.isDirty;
  const hasAnyDirty = connectionDirty || aiDirty;

  useEffect(() => {
    if (!hasAnyDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasAnyDirty]);

  useEffect(() => {
    if (contentViewportRef.current) {
      contentViewportRef.current.scrollTop = 0;
    }
  }, [activeSection]);

  useEffect(() => {
    const onHashChange = () => {
      setActiveSection(resolveSectionFromHash());
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        if (activeSection === "connection") {
          event.preventDefault();
          void controller.handleConnectionSubmit();
        } else if (activeSection === "ai") {
          event.preventDefault();
          void controller.handleAiSubmit();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSection, controller]);

  const applySectionChange = (id: OptionsSectionId) => {
    setActiveSection(id);
    if (typeof window !== "undefined" && window.history?.replaceState) {
      window.history.replaceState(null, "", `#${id}`);
    }
  };

  const handleSelectSection = (id: OptionsSectionId) => {
    if (id === activeSection) return;
    const leavingDirtyForm =
      (activeSection === "connection" && connectionDirty) ||
      (activeSection === "ai" && aiDirty);
    if (leavingDirtyForm) {
      setPendingSection(id);
      return;
    }
    applySectionChange(id);
  };

  const handleConfirmDiscardSectionLeave = () => {
    if (!pendingSection) return;
    if (activeSection === "connection") {
      controller.connectionForm.reset();
    } else if (activeSection === "ai") {
      controller.aiForm.reset();
    }
    const target = pendingSection;
    setPendingSection(null);
    applySectionChange(target);
  };

  const handleOpenTemplateFromSites = (templateId: string) => {
    setRequestedTemplateId(templateId);
    handleSelectSection("templates");
  };

  let containerMaxWidth = "max-w-3xl";
  if (activeSection === "templates") containerMaxWidth = "max-w-[1440px]";
  else if (activeSection === "sites") containerMaxWidth = "max-w-5xl";

  const navItems: readonly {
    readonly id: OptionsSectionId;
    readonly label: string;
    readonly icon: React.ReactNode;
    readonly badge?: string | undefined;
    readonly dirty?: boolean | undefined;
  }[] = [
    {
      id: "connection",
      label: t("clipper.optionsNavConnection"),
      icon: <PlugIcon className="size-3.5" />,
      dirty: connectionDirty,
    },
    {
      id: "appearance",
      label: t("clipper.optionsNavAppearance"),
      icon: <BlendIcon className="size-3.5" />,
    },
    {
      id: "capture",
      label: t("clipper.optionsNavCapture"),
      icon: <SlidersHorizontalIcon className="size-3.5" />,
    },
    {
      id: "sites",
      label: t("clipper.optionsNavSites"),
      icon: <GlobeIcon className="size-3.5" />,
    },
    {
      id: "ai",
      label: t("clipper.optionsNavAi"),
      icon: <BotIcon className="size-3.5" />,
      dirty: aiDirty,
    },
    {
      id: "templates",
      label: t("clipper.optionsNavTemplates"),
      icon: <CodeFileIcon className="size-3.5" />,
    },
    {
      id: "system",
      label: t("clipper.optionsNavSystem"),
      icon: <KeyboardIcon className="size-3.5" />,
      badge: controller.offlineQueue.length > 0 ? String(controller.offlineQueue.length) : undefined,
    },
  ];

  const templateClient = useMemo(
    () =>
      controller.hasValidCredentials
        ? createClipperSdkClient({
            serverUrl: normalizeServerUrl(controller.watchedServerUrl),
            token: controller.watchedToken.trim(),
          })
        : null,
    [controller.hasValidCredentials, controller.watchedServerUrl, controller.watchedToken],
  );

  return (
    <ClipperPageFrame
      iconPackPreference={controller.capture.iconPackPreference}
      previewIconPackPreference={previewIconPackPreference}
      previewSkinId={previewSkinId}
      skinId={controller.capture.uiSkinId}
      skinMenuOpen={skinMenuOpen}
      toastClassName="sm:end-4 sm:bottom-4 sm:w-60"
    >
        <div
          className="flex h-dvh min-h-dvh w-full flex-col overflow-hidden bg-background text-foreground md:flex-row"
          data-testid="clipper-options-shell"
        >
          <aside
            aria-label={t("clipper.optionsPageTitle")}
            className="hidden w-[236px] shrink-0 flex-col border-r border-[var(--inkade-divider)] bg-sidebar/60 md:flex lg:w-[252px]"
          >
            <div className="flex shrink-0 flex-col gap-3 border-b border-[var(--inkade-divider)] px-4 pt-5 pb-4">
              <div className="flex items-center gap-2.5">
                <InkadeLogo
                  alt="Inkade"
                  className="size-7 shrink-0 rounded-[7px] shadow-xs"
                  data-testid="clipper-brand-logo"
                />
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-[13.5px] font-semibold tracking-tight text-foreground">
                    {t("clipper.optionsPageTitle")}
                  </span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    {t("clipper.extensionTitle")}
                  </span>
                </div>
              </div>
              <p className="m-0 text-[11px] leading-relaxed text-muted-foreground">
                {t("clipper.optionsPageSubtitle")}
              </p>
              {controller.connInfo ? (
                <Badge
                  className="w-fit max-w-full"
                  size="sm"
                  variant="success"
                >
                  <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
                  <span className="truncate">{controller.connInfo.tokenName}</span>
                </Badge>
              ) : null}
            </div>

            <nav
              aria-label={t("clipper.optionsPageTitle")}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <ScrollArea className="min-h-0 flex-1" lockAxis="x" overscrollContain>
                <div className="px-2.5 py-3">
                  <GlideHighlight
                className="flex flex-col gap-0.5"
                highlightClassName="rounded-md bg-sidebar-accent"
                mode="pointer"
              >
                {navItems.map((item) => {
                  const active = activeSection === item.id;
                  return (
                    <Button
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "relative z-10 w-full justify-between font-medium",
                        active
                          ? "border-transparent bg-sidebar-accent text-foreground in-data-[glide-visible=true]:hover:bg-transparent"
                          : "border-transparent text-muted-foreground hover:bg-sidebar-accent/70 in-data-[glide-visible=true]:hover:bg-transparent hover:text-foreground",
                      )}
                      data-glide-item
                      key={item.id}
                      onClick={() => handleSelectSection(item.id)}
                      size="sm"
                      variant="ghost"
                    >
                      <span className="inline-flex items-center gap-2">
                        {item.icon}
                        <span>{item.label}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        {item.dirty ? (
                          <span
                            aria-label={t("clipper.unsavedChangesBadge")}
                            className="size-1.5 shrink-0 rounded-full bg-warning"
                            data-testid={`options-nav-dirty-${item.id}`}
                          />
                        ) : null}
                        {item.badge ? (
                          <Badge className="tabular-nums" size="sm" variant="secondary">
                            {item.badge}
                          </Badge>
                        ) : null}
                      </span>
                    </Button>
                  );
                })}
                  </GlideHighlight>
                </div>
              </ScrollArea>
            </nav>
          </aside>

          <header className="flex shrink-0 flex-col gap-3 border-b border-[var(--inkade-divider)] bg-sidebar/60 px-4 py-3 md:hidden">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <InkadeLogo alt="Inkade" className="size-6 shrink-0 rounded-md shadow-xs" />
                <span className="truncate text-sm font-semibold text-foreground">
                  {t("clipper.optionsPageTitle")}
                </span>
              </div>
              {controller.connInfo ? (
                <Badge className="shrink-0" size="sm" variant="success">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
                  <span>{controller.connInfo.tokenName}</span>
                </Badge>
              ) : null}
            </div>
            <nav aria-label={t("clipper.optionsPageTitle")} className="flex flex-wrap gap-1">
              {navItems.map((item) => {
                const active = activeSection === item.id;
                return (
                  <Button
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "font-medium",
                      active
                        ? "border-transparent bg-accent/85 text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                    key={item.id}
                    onClick={() => handleSelectSection(item.id)}
                    size="xs"
                    variant="ghost"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {item.icon}
                      <span>{item.label}</span>
                      {item.dirty ? (
                        <span
                          aria-label={t("clipper.unsavedChangesBadge")}
                          className="size-1.5 shrink-0 rounded-full bg-warning"
                        />
                      ) : null}
                      {item.badge ? (
                        <Badge className="tabular-nums" size="sm" variant="secondary">
                          {item.badge}
                        </Badge>
                      ) : null}
                    </span>
                  </Button>
                );
              })}
            </nav>
          </header>

          <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
            <ScrollArea
              className="min-h-0 flex-1"
              lockAxis="x"
              overscrollContain
              viewportRef={contentViewportRef}
            >
              <div
                className={cn(
                  "mx-auto flex w-full flex-col gap-6 px-4 py-6 md:px-10 md:py-10",
                  containerMaxWidth,
                )}
              >
              {activeSection === "connection" ? (
                <OptionsConnectionSection
                  connInfo={controller.connInfo}
                  form={controller.connectionForm}
                  onProbeLocalServer={() => void controller.handleProbeLocalServer()}
                  onSubmit={(e) => void controller.handleConnectionSubmit(e)}
                  onTestConnection={() => void controller.handleTestConnection()}
                  probing={controller.probing}
                  testing={controller.testing}
                />
              ) : null}

              {activeSection === "appearance" ? (
                <OptionsAppearanceSection
                  capture={controller.capture}
                  onPreviewIconPackChange={setPreviewIconPackPreference}
                  onPreviewSkinChange={setPreviewSkinId}
                  onSkinMenuOpenChange={setSkinMenuOpen}
                  onUpdatePatch={(nextPatch) => void controller.updateCapturePatch(nextPatch)}
                  previewIconPackPreference={previewIconPackPreference}
                  previewSkinId={previewSkinId}
                  skinMenuOpen={skinMenuOpen}
                />
              ) : null}

              {activeSection === "capture" ? (
                <OptionsCaptureSection
                  capture={controller.capture}
                  onUpdatePatch={(nextPatch) => void controller.updateCapturePatch(nextPatch)}
                  spaces={controller.spaces}
                  tagSuggestions={controller.tagSuggestions}
                />
              ) : null}

              {activeSection === "sites" ? (
                <OptionsSitesSection
                  capture={controller.capture}
                  onOpenTemplate={handleOpenTemplateFromSites}
                  onStatus={controller.setStatus}
                  onUpdatePatch={(nextPatch) => void controller.updateCapturePatch(nextPatch)}
                />
              ) : null}

              {activeSection === "ai" ? (
                <OptionsAiSection
                  form={controller.aiForm}
                  onProviderChange={controller.handleAiProviderChange}
                  onSubmit={(e) => void controller.handleAiSubmit(e)}
                  onTestAi={() => void controller.handleTestAi()}
                  testingAi={controller.testingAi}
                />
              ) : null}

              {activeSection === "templates" ? (
                <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
                  <LazyTemplateManager
                    client={templateClient}
                    initialTemplateId={requestedTemplateId}
                    onConsumeInitialTemplateId={() => setRequestedTemplateId(null)}
                    spaces={controller.spaces}
                  />
                </Suspense>
              ) : null}

              {activeSection === "system" ? (
                <OptionsSystemSection
                  busyQueueId={controller.busyQueueId}
                  copiedQueueId={controller.copiedQueueId}
                  flushingQueue={controller.flushingQueue}
                  hasValidCredentials={controller.hasSavedCredentials}
                  offlineQueue={controller.offlineQueue}
                  onClearDrafts={() => void controller.handleClearDrafts()}
                  onClearQueue={() => void controller.handleClearQueue()}
                  onClearTagCache={() => void controller.handleClearTagCache()}
                  onCopyItemMarkdown={(item) => void controller.handleCopyQueueMarkdown(item)}
                  onFlushQueue={() => void controller.handleFlushQueue()}
                  onRemoveItem={(id) => void controller.handleRemoveQueueItem(id)}
                  onRetryItem={(id, confirmOutbound) =>
                    controller.handleRetryQueueItem(id, confirmOutbound)
                  }
                  quarantineBusyScopeKey={controller.quarantineBusyScopeKey}
                  quarantineCanRecover={controller.canRecoverQuarantine}
                  quarantineMaxSlots={controller.quarantineMaxSlots}
                  quarantineSlots={controller.quarantineSlots}
                  onQuarantineDelete={(scopeKey) =>
                    void controller.handleQuarantineDelete(scopeKey)
                  }
                  onQuarantineExport={(scopeKey) =>
                    void controller.handleQuarantineExport(scopeKey)
                  }
                  onQuarantineRecover={(scopeKey) =>
                    void controller.handleQuarantineRecover(scopeKey)
                  }
                  onStatus={controller.setStatus}
                />
              ) : null}
              </div>
            </ScrollArea>
          </main>
        </div>

        <ConnectionChangeDialog
          backupExported={controller.connectionBackupExported}
          busy={controller.connectionBusy}
          conflict={controller.connectionConflict}
          onCancel={controller.handleConnectionDialogCancel}
          onDecide={controller.handleConnectionDecision}
          open={controller.connectionConflict !== null}
        />

        <ConfirmActionDialog
          cancelLabel={t("clipper.optionsUnsavedLeaveStay")}
          confirmLabel={t("clipper.optionsUnsavedLeaveConfirm")}
          description={t("clipper.optionsUnsavedLeaveDesc")}
          destructive
          onConfirm={handleConfirmDiscardSectionLeave}
          onOpenChange={(open) => {
            if (!open) setPendingSection(null);
          }}
          open={pendingSection !== null}
          testId="options-unsaved-leave-dialog"
          title={t("clipper.optionsUnsavedLeaveTitle")}
        />
      </ClipperPageFrame>
  );
}

mountClipperPage(<OptionsView />);
