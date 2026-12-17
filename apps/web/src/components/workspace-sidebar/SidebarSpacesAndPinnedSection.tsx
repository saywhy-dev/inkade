import type { DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, DocumentKindIcon, GlideHighlight, GridDisclosure, Skeleton } from "@inkade/ui";
import { ChevronRightIcon, PlusIcon } from "@inkade/ui/icons";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { useReadOnlyMode } from "../../features/shell/embed-host-bridge.ts";
import type { NewDocumentNavigationOptions } from "../../features/shell/navigation.ts";
import { readLocalStorageJson, writeLocalStorageJson } from "../../lib/storage.ts";
import { SidebarSpaceTree } from "./SidebarSpaceTree.tsx";

const MAX_PINNED_SIDEBAR_ITEMS = 5;
const DEFAULT_PINNED_SKELETON_COUNT = 3;
const LAST_PINNED_COUNT_KEY_PREFIX = "inkade:sidebar:last-pinned-count:v1:";
const PINNED_SKELETON_WIDTHS = ["w-4/5", "w-3/4", "w-5/6", "w-2/3", "w-4/5"] as const;

function buildLastPinnedCountKey(workspaceId: string | undefined): string {
  return `${LAST_PINNED_COUNT_KEY_PREFIX}${workspaceId ?? "default"}`;
}

export function readLastPinnedCount(workspaceId?: string): number | null {
  const raw = readLocalStorageJson<unknown>(buildLastPinnedCountKey(workspaceId));
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const clamped = Math.round(raw);
  if (clamped < 0) return 0;
  if (clamped > MAX_PINNED_SIDEBAR_ITEMS) return MAX_PINNED_SIDEBAR_ITEMS;
  return clamped;
}

export function writeLastPinnedCount(workspaceId: string | undefined, count: number): void {
  const clamped = Math.max(0, Math.min(MAX_PINNED_SIDEBAR_ITEMS, Math.round(count)));
  writeLocalStorageJson(buildLastPinnedCountKey(workspaceId), clamped);
}

export interface SidebarSpacesAndPinnedSectionProps {
  readonly pathname: string;
  readonly activeSpaceId: SpaceId | null;
  readonly spaces: readonly Space[];
  readonly pinnedDocs: readonly Pick<DocumentSummary, "id" | "kind" | "title">[];
  readonly docsLoading?: boolean | undefined;
  readonly workspaceId?: string | undefined;
  readonly spaceDocCountMap: ReadonlyMap<string, number>;
  readonly pinnedExpanded: boolean;
  readonly spacesExpanded: boolean;
  readonly onTogglePinned: () => void;
  readonly onToggleSpaces: () => void;
  readonly onOpenSpaceDialog: (options: {
    readonly editingSpace?: Space | null | undefined;
    readonly defaultParentId?: SpaceId | null | undefined;
  }) => void;
  readonly onOpenNewDoc: (options?: NewDocumentNavigationOptions) => void;
  readonly onPublishGarden: (space: Space) => void;
  readonly onCloseDrawers: () => void;
}

function SidebarPinnedSkeletonGroup({
  pinnedExpanded,
  rowCount,
  onTogglePinned,
}: {
  readonly pinnedExpanded: boolean;
  readonly rowCount: number;
  readonly onTogglePinned: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div aria-busy="true" className="flex flex-col gap-1" data-testid="sidebar-pinned-skeleton">
      <button
        aria-expanded={pinnedExpanded}
        className="flex h-6 w-full cursor-pointer items-center justify-between px-2.5 py-0.5 text-left text-[11px] font-medium uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
        onClick={onTogglePinned}
        type="button"
      >
        <span className="flex items-center gap-1">
          <ChevronRightIcon
            className={cn(
              "size-3 transition-transform duration-[var(--duration-fast)] ease-[var(--ease-out-strong)]",
              pinnedExpanded && "rotate-90",
            )}
          />
          <span>{t("nav.pinned")}</span>
        </span>
        <Skeleton className="h-3 w-4 rounded-sm" />
      </button>
      {pinnedExpanded ? (
        <div className="flex flex-col gap-0.5">
          {PINNED_SKELETON_WIDTHS.slice(0, rowCount).map((widthClass, idx) => (
            <div className="flex h-7 items-center gap-2 rounded-md px-2.5" key={idx}>
              <Skeleton className="size-3.5 shrink-0 rounded-sm" />
              <Skeleton className={cn("h-3.5 rounded-sm", widthClass)} />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SidebarPinnedDocsGroup({
  pathname,
  pinnedDocs,
  pinnedExpanded,
  onTogglePinned,
  onCloseDrawers,
}: {
  readonly pathname: string;
  readonly pinnedDocs: readonly Pick<DocumentSummary, "id" | "kind" | "title">[];
  readonly pinnedExpanded: boolean;
  readonly onTogglePinned: () => void;
  readonly onCloseDrawers: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [animateToggle, setAnimateToggle] = useState(false);
  const handleToggle = useCallback(() => {
    setAnimateToggle(true);
    onTogglePinned();
  }, [onTogglePinned]);

  return (
    <div className="flex flex-col gap-1" data-testid="sidebar-pinned-section">
      <button
        aria-expanded={pinnedExpanded}
        className="flex h-6 w-full cursor-pointer items-center justify-between px-2.5 py-0.5 text-left text-[11px] font-medium uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
        onClick={handleToggle}
        type="button"
      >
        <span className="flex items-center gap-1">
          <ChevronRightIcon
            className={cn(
              "size-3 transition-transform duration-[var(--duration-fast)] ease-[var(--ease-out-strong)]",
              pinnedExpanded && "rotate-90",
            )}
          />
          <span>{t("nav.pinned")}</span>
        </span>
        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
          {pinnedDocs.length}
        </span>
      </button>
      <GridDisclosure className={animateToggle ? undefined : "transition-none"} open={pinnedExpanded}>
        <GlideHighlight className="flex flex-col gap-0.5" highlightClassName="rounded-md bg-sidebar-accent/75" mode="pointer">
          {pinnedDocs.slice(0, MAX_PINNED_SIDEBAR_ITEMS).map((doc) => (
            <Link
              className={cn(
                "relative z-10 flex h-7 items-center gap-2 rounded-md px-2.5 text-sm transition-colors duration-[var(--duration-micro)]",
                pathname === `/docs/${doc.id}`
                  ? "bg-sidebar-accent text-sidebar-accent-foreground"
                  : "text-sidebar-foreground hover:bg-sidebar-accent/70 in-data-[glide-visible=true]:hover:bg-transparent hover:text-sidebar-accent-foreground",
              )}
              data-glide-item
              key={doc.id}
              onClick={onCloseDrawers}
              params={{ docId: doc.id }}
              to="/docs/$docId"
            >
              <DocumentKindIcon kind={doc.kind} size="xs" />
              <span className="truncate">{doc.title}</span>
            </Link>
          ))}
        </GlideHighlight>
      </GridDisclosure>
    </div>
  );
}

function renderPinnedSectionContent(params: {
  readonly pinnedDocs: readonly Pick<DocumentSummary, "id" | "kind" | "title">[];
  readonly showPinnedSkeleton: boolean;
  readonly skeletonRowCount: number;
  readonly pinnedExpanded: boolean;
  readonly pathname: string;
  readonly onTogglePinned: () => void;
  readonly onCloseDrawers: () => void;
}): React.ReactElement | null {
  if (params.pinnedDocs.length > 0) {
    return (
      <SidebarPinnedDocsGroup
        onCloseDrawers={params.onCloseDrawers}
        onTogglePinned={params.onTogglePinned}
        pathname={params.pathname}
        pinnedDocs={params.pinnedDocs}
        pinnedExpanded={params.pinnedExpanded}
      />
    );
  }
  if (params.showPinnedSkeleton) {
    return (
      <SidebarPinnedSkeletonGroup
        onTogglePinned={params.onTogglePinned}
        pinnedExpanded={params.pinnedExpanded}
        rowCount={params.skeletonRowCount}
      />
    );
  }
  return null;
}

export function SidebarSpacesAndPinnedSection({
  pathname,
  activeSpaceId,
  spaces,
  pinnedDocs,
  docsLoading = false,
  workspaceId,
  spaceDocCountMap,
  pinnedExpanded,
  spacesExpanded,
  onTogglePinned,
  onToggleSpaces,
  onOpenSpaceDialog,
  onOpenNewDoc,
  onPublishGarden,
  onCloseDrawers,
}: SidebarSpacesAndPinnedSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isReadOnly = useReadOnlyMode();
  const [animateSpaces, setAnimateSpaces] = useState(false);

  const handleToggleSpaces = useCallback(() => {
    setAnimateSpaces(true);
    onToggleSpaces();
  }, [onToggleSpaces]);

  useEffect(() => {
    if (!docsLoading) {
      writeLastPinnedCount(workspaceId, pinnedDocs.length);
    }
  }, [docsLoading, pinnedDocs.length, workspaceId]);

  const cachedPinnedCount = docsLoading && pinnedDocs.length === 0 ? readLastPinnedCount(workspaceId) : null;
  const skeletonRowCount = cachedPinnedCount ?? DEFAULT_PINNED_SKELETON_COUNT;
  const showPinnedSkeleton = pinnedDocs.length === 0 && docsLoading && skeletonRowCount > 0;

  return (
    <>
      {renderPinnedSectionContent({
        pinnedDocs,
        showPinnedSkeleton,
        skeletonRowCount,
        pinnedExpanded,
        pathname,
        onTogglePinned,
        onCloseDrawers,
      })}

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between px-2.5">
          <button
            aria-expanded={spacesExpanded}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 py-0.5 text-left text-[11px] font-medium uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
            onClick={handleToggleSpaces}
            type="button"
          >
            <ChevronRightIcon
              className={cn(
                "size-3 shrink-0 transition-transform duration-[var(--duration-fast)] ease-[var(--ease-out-strong)]",
                spacesExpanded && "rotate-90",
              )}
            />
            <span className="truncate">{t("nav.spaces")}</span>
          </button>
          {!isReadOnly ? (
            <Button
              aria-label={t("nav.newSpace")}
              className="size-5 text-muted-foreground"
              onClick={() => onOpenSpaceDialog({})}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <PlusIcon />
            </Button>
          ) : null}
        </div>
        <GridDisclosure className={animateSpaces ? undefined : "transition-none"} open={spacesExpanded}>
          <SidebarSpaceTree
            activeSpaceId={activeSpaceId}
            onCloseDrawers={onCloseDrawers}
            onOpenNewDoc={onOpenNewDoc}
            onOpenSpaceDialog={onOpenSpaceDialog}
            onPublishGarden={onPublishGarden}
            onSelectSpace={onCloseDrawers}
            spaceDocCountMap={spaceDocCountMap}
            spaces={spaces}
          />
        </GridDisclosure>
      </div>
    </>
  );
}
