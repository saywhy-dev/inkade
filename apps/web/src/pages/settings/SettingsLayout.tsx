import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueries, useInkadeClient } from "@inkade/sdk/react";
import { Button, cn, GlideHighlight, Input, Kbd, ScrollArea } from "@inkade/ui";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArchiveUpMinimalisticIcon } from "@solar-icons/react/linear/archive-up-minimalistic";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { CodeFileIcon } from "@solar-icons/react/linear/code-file";
import { DocumentTextIcon } from "@solar-icons/react/linear/document-text";
import { FolderKanbanIcon } from "@solar-icons/react/linear/folder-kanban";
import { KeyboardIcon } from "@solar-icons/react/linear/keyboard";
import { KeyMinimalisticIcon } from "@solar-icons/react/linear/key-minimalistic";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { PaletteIcon } from "@solar-icons/react/linear/palette";
import { ServerSquareUpdateIcon } from "@solar-icons/react/linear/server-square-update";
import { ShieldCheckIcon } from "@solar-icons/react/linear/shield-check";
import { ShieldKeyholeIcon } from "@solar-icons/react/linear/shield-keyhole";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import { SsdRoundIcon } from "@solar-icons/react/linear/ssd-round";
import { UserCheckIcon } from "@solar-icons/react/linear/user-check";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import { hasActiveOverlayInDom, isEditableEventTarget, isImeEvent } from "../../lib/shortcuts.ts";
import {
  filterSettingsItems,
  filterSettingsSections,
  formatByteSize,
  getSettingsSectionMeta,
  groupSettingsSections,
  type SettingsGroupId,
  type SettingsItemMeta,
  type SettingsSectionId,
  type SettingsTranslationKey,
} from "./types.ts";
import { SettingsHighlightContext } from "./settings-search-context.tsx";

const SECTION_ICONS: Readonly<Record<SettingsSectionId, React.ReactNode>> = {
  appearance: <PaletteIcon className="size-4 shrink-0" />,
  shortcuts: <KeyboardIcon className="size-4 shrink-0" />,
  account: <UserCheckIcon className="size-4 shrink-0" />,
  spaces: <FolderKanbanIcon className="size-4 shrink-0" />,
  templates: <CodeFileIcon className="size-4 shrink-0" />,
  storage: <SsdRoundIcon className="size-4 shrink-0" />,
  backup: <ArchiveUpMinimalisticIcon className="size-4 shrink-0" />,
  rag: <SparklesIcon className="size-4 shrink-0" />,
  sync: <ServerSquareUpdateIcon className="size-4 shrink-0" />,
  tokens: <KeyMinimalisticIcon className="size-4 shrink-0" />,
  "scope-rules": <ShieldKeyholeIcon className="size-4 shrink-0" />,
  "audit-logs": <DocumentTextIcon className="size-4 shrink-0" />,
  security: <ShieldCheckIcon className="size-4 shrink-0" />,
  "share-links": <LinkMinimalistic2Icon className="size-4 shrink-0" />,
};

const GROUP_LABEL_KEYS: Readonly<Record<SettingsGroupId, SettingsTranslationKey>> = {
  personal: "settings.groupPersonal",
  workspace: "settings.groupWorkspace",
  intelligence: "settings.groupIntelligence",
  agentSecurity: "settings.groupAgentSecurity",
};

export interface SettingsLayoutProps {
  readonly activeSection: SettingsSectionId;
  readonly children: React.ReactNode;
  readonly mode?: "page" | "modal" | undefined;
  readonly onSelectSection?: ((section: SettingsSectionId) => void) | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly onOpenFullPage?: (() => void) | undefined;
}

export function SettingsLayout({
  activeSection,
  children,
  mode = "page",
  onSelectSection,
  onClose,
  onOpenFullPage,
}: SettingsLayoutProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigate = useNavigate();
  const [filterQuery, setFilterQuery] = useState("");
  const [highlightedSettingId, setHighlightedSettingId] = useState<string | null>(null);
  const isModal = mode === "modal";
  const contentViewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (contentViewportRef.current && !highlightedSettingId) {
      contentViewportRef.current.scrollTop = 0;
    }
  }, [activeSection, isModal, highlightedSettingId]);

  useEffect(() => {
    if (!highlightedSettingId) return;
    let rafId = 0;
    rafId = window.requestAnimationFrame(() => {
      const root = contentViewportRef.current ?? document;
      const targetEl = root.querySelector<HTMLElement>(
        `[data-setting-id="${highlightedSettingId}"]`,
      );
      if (targetEl && typeof targetEl.scrollIntoView === "function") {
        targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
    const timer = window.setTimeout(() => {
      setHighlightedSettingId(null);
    }, 4500);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timer);
    };
  }, [activeSection, highlightedSettingId]);

  const railSummaryQuery = useQuery({
    ...inkadeQueries.workspaceSummary(client),
    retry: false,
    staleTime: 30_000,
  });

  const railBucketsQuery = useQuery({
    ...inkadeQueries.storageBuckets(client),
    retry: false,
    staleTime: 30_000,
  });

  const railTokensQuery = useQuery({
    ...inkadeQueries.tokens(client),
    retry: false,
    staleTime: 30_000,
  });

  const railTotalDocs =
    railBucketsQuery.data?.totalDocumentCount ??
    (railSummaryQuery.data?.spaces ?? []).reduce((sum, entry) => sum + entry.activeCount, 0);
  const railIndexedDocs = railBucketsQuery.data?.indexedCount ?? railTotalDocs;
  const railUsedBytes = railBucketsQuery.data?.totalUsedBytes ?? null;
  const railActiveTokens = (railTokensQuery.data ?? []).filter(
    (tok) => tok.revokedAt === null,
  ).length;

  const onEscapeKeyDown = useCallback(
    (event: KeyboardEvent): void => {
      if (isModal) return;
      if (event.key !== "Escape" || event.defaultPrevented || isImeEvent(event)) return;
      if (isEditableEventTarget(event.target)) return;
      if (hasActiveOverlayInDom()) return;
      event.preventDefault();
      if (onClose) {
        onClose();
      } else {
        void navigate({ to: "/daily" });
      }
    },
    [isModal, navigate, onClose],
  );

  useEventListener("keydown", onEscapeKeyDown);

  const matchedItems = useMemo(
    () =>
      filterSettingsItems(
        filterQuery,
        (item) =>
          `${t(item.labelKey)} ${item.descriptionKey ? t(item.descriptionKey) : ""}`,
      ),
    [filterQuery, t],
  );

  const matchedSectionIds = useMemo(
    () => new Set(matchedItems.map((item) => item.sectionId)),
    [matchedItems],
  );

  const filteredSections = useMemo(
    () =>
      filterSettingsSections(
        filterQuery,
        (meta) => `${t(meta.labelKey)} ${t(meta.descriptionKey)}`,
      ).filter((meta, idx, arr) => {
        if (!filterQuery.trim()) return true;
        return arr.indexOf(meta) === idx || matchedSectionIds.has(meta.id);
      }),
    [filterQuery, matchedSectionIds, t],
  );

  const mergedFilteredSections = useMemo(() => {
    if (!filterQuery.trim()) return filteredSections;
    const directIds = new Set(filteredSections.map((s) => s.id));
    const missing = [...matchedSectionIds]
      .filter((id) => !directIds.has(id))
      .map((id) => getSettingsSectionMeta(id));
    return [...filteredSections, ...missing];
  }, [filterQuery, filteredSections, matchedSectionIds]);

  const groupedSections = useMemo(
    () => groupSettingsSections(mergedFilteredSections),
    [mergedFilteredSections],
  );

  const handleSelectMatchedItem = useCallback(
    (item: SettingsItemMeta) => {
      setHighlightedSettingId(item.id);
      if (item.sectionId !== activeSection) {
        if (isModal) {
          onSelectSection?.(item.sectionId);
        } else {
          void navigate({ to: "/settings/$section", params: { section: item.sectionId } });
        }
      }
    },
    [activeSection, isModal, navigate, onSelectSection],
  );

  const activeMeta = getSettingsSectionMeta(activeSection);

  return (
    <SettingsHighlightContext.Provider value={highlightedSettingId}>
    <div
      className={cn(
        "flex flex-col md:flex-row",
        isModal ? "h-full min-h-0" : "min-h-full",
      )}
    >
      {/* Desktop Linear-style Secondary Settings Sidebar */}
      <aside
        aria-label={t("settings.settingsNavAria")}
        className={cn(
          "hidden w-[228px] shrink-0 flex-col border-r border-border bg-sidebar/60 md:flex lg:w-[244px]",
          isModal ? "h-full min-h-0" : "md:sticky md:top-0 md:h-svh",
        )}
      >
        <div className="flex shrink-0 flex-col gap-3 px-2.5 py-3">
          {isModal ? (
            <div className="flex items-center px-1 pt-0.5">
              <span className="text-sm font-semibold tracking-tight text-foreground">
                {t("common.settings")}
              </span>
            </div>
          ) : (
            <Button
              className="w-full justify-between px-2.5 text-muted-foreground hover:text-foreground"
              onClick={() => {
                if (onClose) onClose();
                else void navigate({ to: "/daily" });
              }}
              size="sm"
              variant="ghost"
            >
              <span className="flex items-center gap-2">
                <ArrowLeftIcon className="size-3.5" />
                <span>{t("settings.backToWorkspace")}</span>
              </span>
              <Kbd>Esc</Kbd>
            </Button>
          )}

          <Input
            aria-label={t("settings.filterSectionsPlaceholder")}
            endAddon={
              filterQuery ? (
                <button
                  aria-label={t("settings.clearFilter")}
                  className="cursor-pointer rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
                  onClick={() => setFilterQuery("")}
                  type="button"
                >
                  <CloseIcon className="size-3" />
                </button>
              ) : undefined
            }
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder={t("settings.filterSectionsPlaceholder")}
            size="sm"
            startAddon={<MagnifierIcon />}
            value={filterQuery}
          />
        </div>

        <ScrollArea className="min-h-0 flex-1" scrollFade>
          <nav aria-label={t("settings.settingsNavAria")} className="flex flex-col gap-2.5 px-2.5 py-2">
            {matchedItems.length > 0 && (
              <div className="flex flex-col gap-0.5 border-b border-border/60 pb-2" data-testid="settings-matched-items">
                <div className="px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {t("settings.matchedSettingsTitle")}
                </div>
                {matchedItems.slice(0, 8).map((item) => {
                  const isMatchHighlighted = highlightedSettingId === item.id;
                  const sectionMeta = getSettingsSectionMeta(item.sectionId);
                  return (
                    <button
                      className={cn(
                        "flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-sidebar-accent",
                        isMatchHighlighted && "bg-primary/10 text-primary",
                      )}
                      data-testid={`settings-search-hit-${item.id}`}
                      key={item.id}
                      onClick={() => handleSelectMatchedItem(item)}
                      type="button"
                    >
                      <span className="truncate text-xs font-medium text-foreground">
                        {t(item.labelKey)}
                      </span>
                      <span className="truncate text-[10px] text-muted-foreground">
                        {t(sectionMeta.labelKey)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {groupedSections.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                {t("settings.noMatchingSections")}
              </p>
            ) : (
              groupedSections.map(({ group, items }) => (
                <div className="flex flex-col gap-0.5" key={group}>
                  <div className="px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {t(GROUP_LABEL_KEYS[group])}
                  </div>
                  <GlideHighlight
                    className="flex flex-col gap-0.5"
                    highlightClassName="rounded-md bg-sidebar-accent"
                    mode="pointer"
                  >
                    {items.map((item) => {
                      const active = item.id === activeSection;
                      const itemClass = cn(
                        "relative z-10 flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-sm transition-colors duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
                        active
                          ? "bg-sidebar-accent text-sidebar-accent-foreground"
                          : "text-sidebar-foreground hover:bg-sidebar-accent in-data-[glide-visible=true]:hover:bg-transparent hover:text-sidebar-accent-foreground",
                      );
                      const inner = (
                        <>
                          <span className={active ? "text-foreground" : "text-muted-foreground"}>
                            {SECTION_ICONS[item.id]}
                          </span>
                          <span className="truncate">{t(item.labelKey)}</span>
                        </>
                      );
                      if (isModal) {
                        return (
                          <button
                            aria-current={active ? "page" : undefined}
                            className={itemClass}
                            data-glide-item
                            key={item.id}
                            onClick={() => onSelectSection?.(item.id)}
                            type="button"
                          >
                            {inner}
                          </button>
                        );
                      }
                      return (
                        <Link
                          className={itemClass}
                          data-glide-item
                          key={item.id}
                          params={{ section: item.id }}
                          to="/settings/$section"
                        >
                          {inner}
                        </Link>
                      );
                    })}
                  </GlideHighlight>
                </div>
              ))
            )}
          </nav>
        </ScrollArea>

        <div
          className="flex shrink-0 flex-col gap-1.5 border-t border-[var(--inkade-divider)] px-3 py-3 text-xs"
          data-slot="settings-workspace-status"
        >
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full bg-success"
            />
            <span className="truncate">{t("settings.railStatusTitle")}</span>
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>{t("settings.railIndexedCoverage")}</span>
            <span className="font-mono font-medium text-foreground tabular-nums">
              {t("settings.railIndexedValue", {
                indexed: railIndexedDocs,
                total: railTotalDocs,
              })}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>{t("settings.railStorageUsage")}</span>
            <span className="font-mono font-medium text-foreground tabular-nums">
              {railUsedBytes !== null ? formatByteSize(railUsedBytes) : "—"}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>{t("settings.railActiveTokens")}</span>
            <span className="font-mono font-medium text-foreground tabular-nums">
              {t("settings.railTokensCount", { count: railActiveTokens })}
            </span>
          </div>
        </div>
      </aside>

      {/* Mobile Search + Horizontal Section Tabs */}
      <div className="flex shrink-0 flex-col gap-2.5 border-b border-border bg-sidebar/40 px-4 py-3 md:hidden">
        <div className="flex items-center gap-2">
          <Input
            aria-label={t("settings.filterSectionsPlaceholder")}
            className="flex-1"
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder={t("settings.filterSectionsPlaceholder")}
            size="sm"
            startAddon={<MagnifierIcon />}
            value={filterQuery}
          />
          {isModal && onOpenFullPage ? (
            <Button onClick={onOpenFullPage} size="sm" variant="outline">
              <SquareTopDownIcon />
              <span>{t("settings.openFullPage")}</span>
            </Button>
          ) : null}
          {isModal && onClose ? (
            <Button
              aria-label={t("settings.closeSettingsModalAria")}
              onClick={onClose}
              size="icon-sm"
              variant="ghost"
            >
              <CloseIcon />
            </Button>
          ) : null}
        </div>

        <nav
          aria-label={t("settings.settingsNavAria")}
          className="flex items-center gap-1.5 overflow-x-auto pb-0.5 pr-6 [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {filteredSections.map((item) => {
            const active = item.id === activeSection;
            const tabClass = cn(
              "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors",
              active
                ? "border-border bg-sidebar-accent text-sidebar-accent-foreground"
                : "border-border bg-background text-muted-foreground hover:text-foreground",
            );
            if (isModal) {
              return (
                <button
                  aria-current={active ? "page" : undefined}
                  className={tabClass}
                  key={item.id}
                  onClick={() => onSelectSection?.(item.id)}
                  type="button"
                >
                  {SECTION_ICONS[item.id]}
                  <span>{t(item.labelKey)}</span>
                </button>
              );
            }
            return (
              <Link
                className={tabClass}
                key={item.id}
                params={{ section: item.id }}
                to="/settings/$section"
              >
                {SECTION_ICONS[item.id]}
                <span>{t(item.labelKey)}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Right Content Canvas */}
      {isModal ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          <div className="hidden h-[var(--inkade-header-h)] shrink-0 items-center justify-between gap-2 border-b border-[var(--inkade-divider)] px-6 md:flex">
            <span className="truncate text-xs font-medium text-muted-foreground">
              {t(GROUP_LABEL_KEYS[activeMeta.group])}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {onOpenFullPage ? (
                <Button onClick={onOpenFullPage} size="xs" variant="outline">
                  <SquareTopDownIcon />
                  <span>{t("settings.openFullPage")}</span>
                </Button>
              ) : null}
              {onClose ? (
                <div className="flex items-center gap-1">
                  <Kbd className="text-[10px]">Esc</Kbd>
                  <Button
                    aria-label={t("settings.closeSettingsModalAria")}
                    onClick={onClose}
                    size="icon-xs"
                    variant="ghost"
                  >
                    <CloseIcon />
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
          <ScrollArea className="min-h-0 flex-1" opticalFade scrollFade viewportRef={contentViewportRef}>
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6 md:px-8 md:py-8">
              {children}
            </div>
          </ScrollArea>
        </div>
      ) : (
        <div className="min-w-0 flex-1">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6 md:px-8 md:py-8">
            {children}
          </div>
        </div>
      )}
    </div>
    </SettingsHighlightContext.Provider>
  );
}
