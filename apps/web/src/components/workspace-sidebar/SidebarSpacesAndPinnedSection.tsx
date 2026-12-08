import type { DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, GlideHighlight, GridDisclosure } from "@inkade/ui";
import { ChevronRightIcon, PinIcon, PlusIcon } from "@inkade/ui/icons";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { useReadOnlyMode } from "../../features/shell/embed-host-bridge.ts";
import type { NewDocumentNavigationOptions } from "../../features/shell/navigation.ts";
import { SpaceTreeView } from "../../features/shell/SpaceTreeView.tsx";

export interface SidebarSpacesAndPinnedSectionProps {
  readonly pathname: string;
  readonly activeSpaceId: SpaceId | null;
  readonly spaces: readonly Space[];
  readonly pinnedDocs: readonly DocumentSummary[];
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

function SidebarPinnedDocsGroup({
  pathname,
  pinnedDocs,
  pinnedExpanded,
  onTogglePinned,
  onCloseDrawers,
}: {
  readonly pathname: string;
  readonly pinnedDocs: readonly DocumentSummary[];
  readonly pinnedExpanded: boolean;
  readonly onTogglePinned: () => void;
  readonly onCloseDrawers: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-1">
      <button
        aria-expanded={pinnedExpanded}
        className="flex w-full cursor-pointer items-center justify-between px-2.5 py-0.5 text-left text-[11px] font-medium uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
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
        <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
          {pinnedDocs.length}
        </span>
      </button>
      <GridDisclosure open={pinnedExpanded}>
        <GlideHighlight className="flex flex-col gap-0.5" highlightClassName="rounded-md bg-sidebar-accent/75" mode="pointer">
          {pinnedDocs.slice(0, 8).map((doc) => (
            <Link
              className={cn(
                "relative z-10 flex items-center gap-2 rounded-md px-2.5 py-1 text-sm transition-colors duration-[var(--duration-micro)]",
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
              <PinIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{doc.title}</span>
            </Link>
          ))}
        </GlideHighlight>
      </GridDisclosure>
    </div>
  );
}

export function SidebarSpacesAndPinnedSection({
  pathname,
  activeSpaceId,
  spaces,
  pinnedDocs,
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

  return (
    <>
      {pinnedDocs.length > 0 ? (
        <SidebarPinnedDocsGroup
          onCloseDrawers={onCloseDrawers}
          onTogglePinned={onTogglePinned}
          pathname={pathname}
          pinnedDocs={pinnedDocs}
          pinnedExpanded={pinnedExpanded}
        />
      ) : null}

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between px-2.5">
          <button
            aria-expanded={spacesExpanded}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 py-0.5 text-left text-[11px] font-medium uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
            onClick={onToggleSpaces}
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
            <button
              aria-label={t("nav.newSpace")}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => onOpenSpaceDialog({})}
              type="button"
            >
              <PlusIcon className="size-3.5" />
            </button>
          ) : null}
        </div>
        <GridDisclosure open={spacesExpanded}>
          <SpaceTreeView
            activeSpaceId={activeSpaceId}
            onOpenSpaceDialog={onOpenSpaceDialog}
            onPublishGarden={(space) => {
              onCloseDrawers();
              onPublishGarden(space);
            }}
            onQuickCreateDoc={(space) => {
              onCloseDrawers();
              onOpenNewDoc({
                spaceId: space.id,
                kind: space.defaultKind === "outline" ? "outline" : "article",
              });
            }}
            onSelectSpace={onCloseDrawers}
            spaceDocCountMap={spaceDocCountMap}
            spaces={spaces}
          />
        </GridDisclosure>
      </div>
    </>
  );
}
