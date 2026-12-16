import type { SavedView } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, ConfirmActionDialog, GlideHighlight, GridDisclosure, SpaceIcon } from "@inkade/ui";
import { ChevronDownIcon, ChevronRightIcon, GlobeIcon, HashtagIcon, PlusIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useState } from "react";
import { useReadOnlyMode } from "../../features/shell/embed-host-bridge.ts";
import type { NestedTagTreeNode } from "../../features/shell/super-command-parser.ts";
import { usePendingConfirm } from "../../lib/use-pending-confirm.ts";

export interface SidebarViewsAndTagsSectionProps {
  readonly savedViews: readonly SavedView[];
  readonly activeSavedViewId: string | null;
  readonly nestedTagTree: readonly NestedTagTreeNode[];
  readonly viewsExpanded: boolean;
  readonly tagsExpanded: boolean;
  readonly expandedTagPaths: ReadonlySet<string>;
  readonly activeLibraryTag: string | null;
  readonly onToggleViewsExpanded: () => void;
  readonly onToggleTagsExpanded: () => void;
  readonly onToggleTagExpand: (tagPath: string) => void;
  readonly onOpenSavedView: (view: SavedView) => void;
  readonly onOpenSavedViewDialog: () => void;
  readonly onPublishSavedView?: ((view: SavedView) => void) | undefined;
  readonly onDeleteSavedView: (viewId: SavedView["id"]) => Promise<unknown> | void;
  readonly deleteSavedViewPending?: boolean | undefined;
  readonly onSelectTag: (tagPath: string) => void;
}

function SidebarTagBranch({
  nodes,
  depth = 0,
  expandedTagPaths,
  activeLibraryTag,
  onToggleTagExpand,
  onSelectTag,
}: {
  readonly nodes: readonly NestedTagTreeNode[];
  readonly depth?: number | undefined;
  readonly expandedTagPaths: ReadonlySet<string>;
  readonly activeLibraryTag: string | null;
  readonly onToggleTagExpand: (tagPath: string) => void;
  readonly onSelectTag: (tagPath: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      {nodes.map((node) => {
        const hasChildren = node.children.length > 0;
        const isExpanded = expandedTagPaths.has(node.fullPath);
        const isActive = activeLibraryTag === node.fullPath;
        return (
          <div key={node.fullPath}>
            <div className="flex items-center gap-1 py-0.5" style={{ paddingLeft: `${depth * 12 + 10}px` }}>
              {hasChildren ? (
                <Button
                  aria-label={isExpanded ? t("nav.collapseTagAria", { tag: node.segment }) : t("nav.expandTagAria", { tag: node.segment })}
                  className="size-4 shrink-0 text-muted-foreground"
                  onClick={() => onToggleTagExpand(node.fullPath)}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  {isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                </Button>
              ) : (
                <span className="w-4 shrink-0" />
              )}
              <button
                aria-pressed={isActive}
                className={cn(
                  "flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-1 ps-1.5 pe-2.5 text-left text-xs transition-colors duration-[var(--duration-micro)]",
                  isActive ? "bg-sidebar-accent text-foreground" : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-foreground",
                )}
                onClick={() => onSelectTag(node.fullPath)}
                type="button"
              >
                <HashtagIcon className="size-3 shrink-0 opacity-60" />
                <span className="truncate">{node.segment}</span>
                <span className="ml-auto font-mono text-[11px] text-muted-foreground tabular-nums">{node.totalCount}</span>
              </button>
            </div>
            {hasChildren && isExpanded ? (
              <SidebarTagBranch
                activeLibraryTag={activeLibraryTag} depth={depth + 1} expandedTagPaths={expandedTagPaths}
                nodes={node.children} onSelectTag={onSelectTag} onToggleTagExpand={onToggleTagExpand}
              />
            ) : null}
          </div>
        );
      })}
    </>
  );
}

function SidebarSavedViewsGroup({
  savedViews, activeSavedViewId, viewsExpanded, isReadOnly,
  onToggleViewsExpanded, onOpenSavedView, onOpenSavedViewDialog, onPublishSavedView, onDeleteSavedView, deleteSavedViewPending,
}: Pick<
  SidebarViewsAndTagsSectionProps,
  "savedViews" | "activeSavedViewId" | "viewsExpanded" | "onToggleViewsExpanded" | "onOpenSavedView" | "onOpenSavedViewDialog" | "onPublishSavedView" | "onDeleteSavedView" | "deleteSavedViewPending"
> & { readonly isReadOnly: boolean }): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [animateToggle, setAnimateToggle] = useState(false);
  const deleteConfirm = usePendingConfirm<SavedView["id"]>(onDeleteSavedView, {
    externalPending: deleteSavedViewPending,
  });
  const pendingDeleteView = savedViews.find((view) => view.id === deleteConfirm.target) ?? null;
  const handleToggle = useCallback(() => {
    setAnimateToggle(true);
    onToggleViewsExpanded();
  }, [onToggleViewsExpanded]);
  if (savedViews.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between px-2.5">
        <button
          aria-expanded={viewsExpanded}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 py-0.5 text-left text-[11px] font-medium uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
          onClick={handleToggle}
          type="button"
        >
          <ChevronRightIcon className={cn("size-3 shrink-0 transition-transform duration-[var(--duration-fast)] ease-[var(--ease-out-strong)]", viewsExpanded && "rotate-90")} />
          <span className="truncate">{t("nav.savedViews")}</span>
        </button>
        {!isReadOnly ? (
          <Button
            aria-label={t("nav.newSavedView")}
            className="size-5 text-muted-foreground"
            onClick={onOpenSavedViewDialog}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <PlusIcon />
          </Button>
        ) : null}
      </div>
      {savedViews.length > 0 ? (
        <GridDisclosure className={animateToggle ? undefined : "transition-none"} open={viewsExpanded}>
          <GlideHighlight className="flex flex-col gap-0.5" highlightClassName="rounded-md bg-sidebar-accent/75" mode="pointer">
            {savedViews.map((view) => {
              const isActiveView = activeSavedViewId === view.id;
              return (
                <div
                  className={cn(
                    "group relative z-10 flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm transition-colors duration-[var(--duration-micro)]",
                    isActiveView ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-sidebar-foreground hover:bg-sidebar-accent/70 in-data-[glide-visible=true]:hover:bg-transparent hover:text-sidebar-accent-foreground",
                  )}
                  data-glide-item key={view.id}
                >
                  <button className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-0.5 text-left" data-kubai-trigger="" onClick={() => onOpenSavedView(view)} type="button">
                    <SpaceIcon color={view.color ?? "slate"} icon={view.icon ?? "Bookmark"} size="xs" tone="mono" />
                    <span className="truncate">{view.name}</span>
                  </button>
                  <div className="pointer-events-none absolute top-1/2 right-1 z-10 flex -translate-y-1/2 items-center gap-0.5 rounded-md border border-border/60 bg-popover/95 px-0.5 py-0.5 opacity-0 shadow-xs backdrop-blur-xs transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
                    {onPublishSavedView ? (
                      <Button aria-label={t("garden.publishAction")} className="size-5 text-muted-foreground" onClick={() => onPublishSavedView(view)} size="icon-xs" title={t("garden.publishAction")} type="button" variant="ghost">
                        <GlobeIcon className="size-3" />
                      </Button>
                    ) : null}
                    <Button aria-label={t("nav.deleteSavedViewAria", { name: view.name })} className="size-5 text-muted-foreground hover:text-destructive-text" disabled={deleteConfirm.pending} onClick={() => deleteConfirm.requestOpen(view.id)} size="icon-xs" type="button" variant="ghost">
                      <TrashIcon className="size-3" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </GlideHighlight>
        </GridDisclosure>
      ) : null}
      <ConfirmActionDialog
        confirmLabel={t("common.delete")}
        destructive
        description={t("tasks.savedViewDeleteConfirmDesc", { name: pendingDeleteView?.name ?? "" })}
        onConfirm={deleteConfirm.confirm}
        onOpenChange={deleteConfirm.handleOpenChange}
        open={deleteConfirm.open}
        pending={deleteConfirm.pending}
        testId="sidebar-saved-view-delete-confirm"
        title={t("tasks.savedViewDeleteConfirmTitle")}
      />
    </div>
  );
}

function SidebarTagsGroup({
  nestedTagTree,
  tagsExpanded,
  expandedTagPaths,
  activeLibraryTag,
  onToggleTagsExpanded,
  onToggleTagExpand,
  onSelectTag,
}: Pick<
  SidebarViewsAndTagsSectionProps,
  | "nestedTagTree"
  | "tagsExpanded"
  | "expandedTagPaths"
  | "activeLibraryTag"
  | "onToggleTagsExpanded"
  | "onToggleTagExpand"
  | "onSelectTag"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [animateToggle, setAnimateToggle] = useState(false);
  const handleToggle = useCallback(() => {
    setAnimateToggle(true);
    onToggleTagsExpanded();
  }, [onToggleTagsExpanded]);

  return (
    <div className="flex flex-col gap-1" data-testid="sidebar-tags-section">
      <button
        aria-expanded={tagsExpanded}
        className="flex w-full cursor-pointer items-center justify-between px-2.5 py-0.5 text-left text-[11px] font-medium uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
        onClick={handleToggle}
        type="button"
      >
        <span className="sr-only">{t("nav.toggleTagsAria")}</span>
        <span className="flex items-center gap-1">
          <ChevronRightIcon className={cn("size-3 transition-transform duration-[var(--duration-fast)] ease-[var(--ease-out-strong)]", tagsExpanded && "rotate-90")} />
          <span>{t("nav.tags")}</span>
        </span>
        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{nestedTagTree.length}</span>
      </button>
      <GridDisclosure className={animateToggle ? undefined : "transition-none"} open={tagsExpanded}>
        <div className="flex flex-col gap-0.5 pt-0.5">
          <SidebarTagBranch
            activeLibraryTag={activeLibraryTag} expandedTagPaths={expandedTagPaths}
            nodes={nestedTagTree} onSelectTag={onSelectTag} onToggleTagExpand={onToggleTagExpand}
          />
        </div>
      </GridDisclosure>
    </div>
  );
}

export function SidebarViewsAndTagsSection(props: SidebarViewsAndTagsSectionProps): React.ReactElement {
  const isReadOnly = useReadOnlyMode();

  return (
    <>
      <SidebarSavedViewsGroup
        activeSavedViewId={props.activeSavedViewId} isReadOnly={isReadOnly}
        onDeleteSavedView={props.onDeleteSavedView} onOpenSavedView={props.onOpenSavedView}
        deleteSavedViewPending={props.deleteSavedViewPending}
        onOpenSavedViewDialog={props.onOpenSavedViewDialog} onPublishSavedView={props.onPublishSavedView}
        onToggleViewsExpanded={props.onToggleViewsExpanded} savedViews={props.savedViews} viewsExpanded={props.viewsExpanded}
      />
      {props.nestedTagTree.length > 0 ? (
        <SidebarTagsGroup
          activeLibraryTag={props.activeLibraryTag}
          expandedTagPaths={props.expandedTagPaths}
          nestedTagTree={props.nestedTagTree}
          onSelectTag={props.onSelectTag}
          onToggleTagExpand={props.onToggleTagExpand}
          onToggleTagsExpanded={props.onToggleTagsExpanded}
          tagsExpanded={props.tagsExpanded}
        />
      ) : null}
    </>
  );
}
