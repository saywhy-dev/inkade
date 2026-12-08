import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  cn,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SpaceIcon,
} from "@inkade/ui";
import {
  ArchiveIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FilePlusIcon,
  FolderPlusIcon,
  GlobeIcon,
  GripVerticalIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
} from "@inkade/ui/icons";
import type React from "react";
import type { SpaceTreeItem } from "../space-hierarchy.ts";

export interface DragSpaceState {
  readonly spaceId: string;
  readonly parentId: string | null;
}

export interface DropTargetSpace {
  readonly spaceId: string;
  readonly position: "before" | "after";
}

export interface SpaceTreeRowCallbacks {
  readonly onToggleExpand: (spaceId: string) => void;
  readonly onSelectSpace: (space: Space) => void;
  readonly onCreateDoc: (space: Space) => void;
  readonly onOpenSpaceDialog: (options: {
    readonly editingSpace?: Space | null | undefined;
    readonly defaultParentId?: SpaceId | null | undefined;
  }) => void;
  readonly onPublishGarden?: ((space: Space) => void) | undefined;
  readonly onArchiveSpace: (space: Space) => void;
  readonly onDragStart: (space: Space) => void;
  readonly onDragEnd: () => void;
  readonly onDragLeave: (spaceId: string) => void;
  readonly onDragOverTarget: (spaceId: string, position: "before" | "after") => void;
  readonly onDropSibling: (
    siblings: readonly SpaceTreeItem[],
    draggedId: string,
    targetId: string,
    position: "before" | "after",
  ) => void;
}

interface SpaceTreeRowActionsProps {
  readonly space: Space;
  readonly docCount: number;
  readonly isReadOnly: boolean;
  readonly callbacks: SpaceTreeRowCallbacks;
}

function SpaceTreeRowActions({
  space,
  docCount,
  isReadOnly,
  callbacks,
}: SpaceTreeRowActionsProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {docCount > 0 ? (
        <span className="px-0.5 font-mono text-[11px] tabular-nums text-muted-foreground group-hover:hidden group-focus-within:hidden group-has-data-popup-open:hidden">
          {docCount}
        </span>
      ) : null}

      {!isReadOnly ? (
        <>
          <button
            aria-label={t("nav.quickCreateInSpace", { name: space.name })}
            className="hidden size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:scale-95 group-hover:inline-flex group-focus-within:inline-flex group-has-data-popup-open:inline-flex"
            onClick={() => callbacks.onCreateDoc(space)}
            title={t("nav.quickCreateInSpace", { name: space.name })}
            type="button"
          >
            <PlusIcon className="size-3.5" />
          </button>

          <Menu>
            <MenuTrigger
              render={
                <button
                  aria-label={t("nav.spaceActions")}
                  className="hidden size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground data-popup-open:inline-flex group-hover:inline-flex group-focus-within:inline-flex"
                  type="button"
                />
              }
            >
              <MoreHorizontalIcon className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => callbacks.onOpenSpaceDialog({ editingSpace: space })}>
                <PencilIcon />
                {t("nav.renameOrEdit")}
              </MenuItem>
              <MenuItem onClick={() => callbacks.onOpenSpaceDialog({ defaultParentId: space.id })}>
                <FolderPlusIcon />
                {t("nav.createSubspace")}
              </MenuItem>
              <MenuItem onClick={() => callbacks.onCreateDoc(space)}>
                <FilePlusIcon />
                {t("nav.newDocHere")}
              </MenuItem>
              {callbacks.onPublishGarden ? (
                <MenuItem onClick={() => callbacks.onPublishGarden?.(space)}>
                  <GlobeIcon />
                  {t("garden.publishAction")}
                </MenuItem>
              ) : null}
              <MenuSeparator />
              <MenuItem
                onClick={() => callbacks.onArchiveSpace(space)}
                variant="destructive"
              >
                <ArchiveIcon />
                {t("nav.archiveSpace")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </>
      ) : null}
    </div>
  );
}

interface SpaceTreeLeadingControlProps {
  readonly space: Space;
  readonly hasChildren: boolean;
  readonly isExpanded: boolean;
  readonly isReadOnly: boolean;
  readonly onToggleExpand: (spaceId: string) => void;
}

function SpaceTreeLeadingControl({
  space,
  hasChildren,
  isExpanded,
  isReadOnly,
  onToggleExpand,
}: SpaceTreeLeadingControlProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (hasChildren) {
    return (
      <button
        aria-label={isExpanded ? t("nav.collapseSubspaces") : t("nav.expandSubspaces")}
        className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-muted"
        onClick={() => onToggleExpand(space.id)}
        type="button"
      >
        {isExpanded ? (
          <ChevronDownIcon className="size-3.5" />
        ) : (
          <ChevronRightIcon className="size-3.5" />
        )}
      </button>
    );
  }

  if (isReadOnly) {
    return <span aria-hidden="true" className="inline-flex w-4 shrink-0" />;
  }

  return (
    <span
      aria-label={t("nav.dragSpaceReorderAria", { name: space.name })}
      className="inline-flex w-4 shrink-0 cursor-grab items-center justify-center text-muted-foreground/0 transition-colors group-hover:text-muted-foreground/70 active:cursor-grabbing"
      role="img"
    >
      <GripVerticalIcon className="size-3" />
    </span>
  );
}

export interface SpaceTreeBranchProps {
  readonly items: readonly SpaceTreeItem[];
  readonly depth?: number | undefined;
  readonly activeSpaceId: string | null;
  readonly expandedSpaceIds: ReadonlySet<string>;
  readonly spaceDocCountMap: ReadonlyMap<string, number>;
  readonly dragSpaceState: DragSpaceState | null;
  readonly dropTargetSpace: DropTargetSpace | null;
  readonly isReadOnly: boolean;
  readonly callbacks: SpaceTreeRowCallbacks;
}

function DropIndicatorLine({
  position,
  depth,
}: {
  readonly position: "before" | "after";
  readonly depth: number;
}): React.ReactElement {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute z-20 h-0.5 rounded-full bg-primary",
        position === "before" ? "-top-[2px]" : "-bottom-[2px]",
      )}
      data-slot="drop-indicator"
      style={{ left: `${depth * 14 + 8}px`, right: "8px" }}
    />
  );
}

interface SpaceTreeItemRowProps {
  readonly item: SpaceTreeItem;
  readonly siblings: readonly SpaceTreeItem[];
  readonly depth: number;
  readonly activeSpaceId: string | null;
  readonly expandedSpaceIds: ReadonlySet<string>;
  readonly spaceDocCountMap: ReadonlyMap<string, number>;
  readonly dragSpaceState: DragSpaceState | null;
  readonly dropTargetSpace: DropTargetSpace | null;
  readonly isReadOnly: boolean;
  readonly callbacks: SpaceTreeRowCallbacks;
}

function SpaceTreeItemRow({
  item,
  siblings,
  depth,
  activeSpaceId,
  expandedSpaceIds,
  spaceDocCountMap,
  dragSpaceState,
  dropTargetSpace,
  isReadOnly,
  callbacks,
}: SpaceTreeItemRowProps): React.ReactElement {
  const hasChildren = item.children.length > 0;
  const isExpanded = expandedSpaceIds.has(item.space.id);
  const active = activeSpaceId === item.space.id;
  const docCount = spaceDocCountMap.get(item.space.id) ?? 0;
  const isDragging = dragSpaceState?.spaceId === item.space.id;
  const isDropBefore =
    dropTargetSpace?.spaceId === item.space.id && dropTargetSpace.position === "before";
  const isDropAfter =
    dropTargetSpace?.spaceId === item.space.id && dropTargetSpace.position === "after";
  const canAcceptDrop =
    !isReadOnly &&
    dragSpaceState !== null &&
    dragSpaceState.parentId === item.space.parentId &&
    dragSpaceState.spaceId !== item.space.id;

  return (
    <div>
      <div
        className={cn(
          "group relative z-10 flex items-center gap-1 rounded-md px-2.5 py-1 text-sm transition-colors duration-[var(--duration-micro)]",
          active
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-sidebar-foreground hover:bg-sidebar-accent/70 in-data-[glide-visible=true]:hover:bg-transparent hover:text-sidebar-accent-foreground",
          isDragging && "opacity-45",
        )}
        data-glide-item
        draggable={!isReadOnly}
        onDragEnd={callbacks.onDragEnd}
        onDragLeave={() => callbacks.onDragLeave(item.space.id)}
        onDragOver={(event) => {
          if (!canAcceptDrop) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const rect = event.currentTarget.getBoundingClientRect();
          const position = event.clientY - rect.top < rect.height / 2 ? "before" : "after";
          callbacks.onDragOverTarget(item.space.id, position);
        }}
        onDragStart={(event) => {
          if (isReadOnly) return;
          event.stopPropagation();
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", item.space.id);
          callbacks.onDragStart(item.space);
        }}
        onDrop={(event) => {
          if (!canAcceptDrop || !dragSpaceState) return;
          event.preventDefault();
          event.stopPropagation();
          const pos =
            dropTargetSpace?.spaceId === item.space.id ? dropTargetSpace.position : "after";
          callbacks.onDropSibling(siblings, dragSpaceState.spaceId, item.space.id, pos);
        }}
        style={{ paddingLeft: `${depth * 12 + 10}px` }}
      >
        {isDropBefore ? <DropIndicatorLine depth={depth} position="before" /> : null}
        {isDropAfter ? <DropIndicatorLine depth={depth} position="after" /> : null}

        <SpaceTreeLeadingControl
          hasChildren={hasChildren}
          isExpanded={isExpanded}
          isReadOnly={isReadOnly}
          onToggleExpand={callbacks.onToggleExpand}
          space={item.space}
        />

        <button
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-0.5 text-left"
          data-kubai-trigger=""
          onClick={() => callbacks.onSelectSpace(item.space)}
          type="button"
        >
          <SpaceIcon color={item.space.color} icon={item.space.icon} size="xs" tone="tinted" />
          <span className="truncate">{item.space.name}</span>
        </button>

        <SpaceTreeRowActions
          callbacks={callbacks}
          docCount={docCount}
          isReadOnly={isReadOnly}
          space={item.space}
        />
      </div>

      {hasChildren && isExpanded ? (
        <SpaceTreeBranch
          activeSpaceId={activeSpaceId}
          callbacks={callbacks}
          depth={depth + 1}
          dragSpaceState={dragSpaceState}
          dropTargetSpace={dropTargetSpace}
          expandedSpaceIds={expandedSpaceIds}
          isReadOnly={isReadOnly}
          items={item.children}
          spaceDocCountMap={spaceDocCountMap}
        />
      ) : null}
    </div>
  );
}

export function SpaceTreeBranch(props: SpaceTreeBranchProps): React.ReactElement {
  const { items, depth = 0, ...rest } = props;
  return (
    <>
      {items.map((item) => (
        <SpaceTreeItemRow key={item.space.id} depth={depth} item={item} siblings={items} {...rest} />
      ))}
    </>
  );
}
