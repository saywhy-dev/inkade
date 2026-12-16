import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Menu,
  MenuPopup,
  MenuTrigger,
  SpaceIcon,
} from "@inkade/ui";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  GripVerticalIcon,
  MoreHorizontalIcon,
  PlusIcon,
} from "@inkade/ui/icons";
import type React from "react";
import {
  EntityContextMenu,
  renderEntityActionEntries,
  type EntityContextMenuEntry,
} from "../../../features/shell/EntityContextMenu.tsx";
import { buildSpaceContextMenuEntries } from "../../../features/shell/EntityContextMenus.tsx";
import type { SpaceTreeItem } from "../../../features/shell/space-hierarchy.ts";
import type { SpaceTreeRowProps } from "./space-tree-row-props.ts";

function DropIndicatorLine({ position, depth }: { readonly position: "before" | "after"; readonly depth: number }): React.ReactElement {
  return (
    <span
      aria-hidden="true"
      className={cn("pointer-events-none absolute z-20 h-0.5 rounded-full bg-primary", position === "before" ? "-top-[2px]" : "-bottom-[2px]")}
      data-slot="drop-indicator"
      style={{ left: `${depth * 14 + 8}px`, right: "8px" }}
    />
  );
}

function SpaceTreeRowDisclosure({
  space,
  hasChildren,
  isExpanded,
  isReadOnly,
  onToggleExpand,
}: {
  readonly space: Space;
  readonly hasChildren: boolean;
  readonly isExpanded: boolean;
  readonly isReadOnly: boolean;
  readonly onToggleExpand: (spaceId: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (hasChildren) {
    return (
      <Button
        aria-label={isExpanded ? t("nav.collapseSubspaces") : t("nav.expandSubspaces")}
        className="size-4 shrink-0"
        onClick={() => onToggleExpand(space.id)}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        {isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
      </Button>
    );
  }
  if (isReadOnly) return <span aria-hidden="true" className="inline-flex w-4 shrink-0" />;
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

function SpaceTreeRowActions({
  space,
  docCount,
  isReadOnly,
  menuEntries,
  onCreateDoc,
}: {
  readonly space: Space;
  readonly docCount: number;
  readonly isReadOnly: boolean;
  readonly menuEntries: readonly EntityContextMenuEntry[];
  readonly onCreateDoc: (space: Space) => void;
}): React.ReactElement {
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
          <Button
            aria-label={t("nav.quickCreateInSpace", { name: space.name })}
            className="hidden size-5 shrink-0 text-muted-foreground active:scale-95 group-hover:inline-flex group-focus-within:inline-flex group-has-data-popup-open:inline-flex"
            onClick={() => onCreateDoc(space)}
            size="icon-xs"
            title={t("nav.quickCreateInSpace", { name: space.name })}
            type="button"
            variant="ghost"
          >
            <PlusIcon />
          </Button>
          <Menu>
            <MenuTrigger
              render={
                <Button
                  aria-label={t("nav.spaceActions")}
                  className="hidden size-5 shrink-0 text-muted-foreground data-popup-open:inline-flex group-hover:inline-flex group-focus-within:inline-flex"
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                />
              }
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">{renderEntityActionEntries(menuEntries, "menu")}</MenuPopup>
          </Menu>
        </>
      ) : null}
    </div>
  );
}

function SpaceTreeRow(props: SpaceTreeRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    item, siblings, depth, activeSpaceId, expandedSpaceIds, spaceDocCountMap,
    dragSpaceState, dropTargetSpace, isReadOnly, contextHandlers,
    onToggleExpand, onSelectSpace, onCreateDoc, onDragStart, onDragEnd, onDragLeave,
    onDragOverTarget, onDropSibling,
  } = props;
  const space = item.space;
  const hasChildren = item.children.length > 0;
  const isExpanded = expandedSpaceIds.has(space.id);
  const active = activeSpaceId === space.id;
  const docCount = spaceDocCountMap.get(space.id) ?? 0;
  const isDragging = dragSpaceState?.spaceId === space.id;
  const isDropBefore = dropTargetSpace?.spaceId === space.id && dropTargetSpace.position === "before";
  const isDropAfter = dropTargetSpace?.spaceId === space.id && dropTargetSpace.position === "after";
  const canAcceptDrop =
    !isReadOnly &&
    dragSpaceState !== null &&
    dragSpaceState.parentId === space.parentId &&
    dragSpaceState.spaceId !== space.id;
  const menuEntries = buildSpaceContextMenuEntries(contextHandlers(space), t);

  return (
    <div>
      <EntityContextMenu items={menuEntries}>
        <div
          className={cn(
            "group relative z-10 flex items-center gap-1 rounded-md px-2.5 py-1 text-sm transition-colors duration-[var(--duration-micro)]",
            active
              ? "bg-sidebar-accent text-sidebar-accent-foreground"
              : "text-sidebar-foreground hover:bg-sidebar-accent/70 in-data-[glide-visible=true]:hover:bg-transparent hover:text-sidebar-accent-foreground",
            isDragging && "opacity-45",
          )}
          data-glide-item
          data-space-id={space.id}
          draggable={!isReadOnly}
          onDragEnd={onDragEnd}
          onDragLeave={() => onDragLeave(space.id)}
          onDragOver={(event) => {
            if (!canAcceptDrop) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            const rect = event.currentTarget.getBoundingClientRect();
            const position = event.clientY - rect.top < rect.height / 2 ? "before" : "after";
            onDragOverTarget(space.id, position);
          }}
          onDragStart={(event) => {
            if (isReadOnly) return;
            event.stopPropagation();
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", space.id);
            onDragStart(space);
          }}
          onDrop={(event) => {
            if (!canAcceptDrop || !dragSpaceState) return;
            event.preventDefault();
            event.stopPropagation();
            const position = dropTargetSpace?.spaceId === space.id ? dropTargetSpace.position : "after";
            onDropSibling(siblings, dragSpaceState.spaceId, space.id, position);
          }}
          style={{ paddingLeft: `${depth * 12 + 10}px` }}
        >
          {isDropBefore ? <DropIndicatorLine depth={depth} position="before" /> : null}
          {isDropAfter ? <DropIndicatorLine depth={depth} position="after" /> : null}

          <SpaceTreeRowDisclosure
            hasChildren={hasChildren}
            isExpanded={isExpanded}
            isReadOnly={isReadOnly}
            onToggleExpand={onToggleExpand}
            space={space}
          />

          <button
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-0.5 text-left"
            data-kubai-trigger=""
            onClick={() => onSelectSpace(space)}
            type="button"
          >
            <SpaceIcon color={space.color} icon={space.icon} size="xs" tone="tinted" />
            <span className="truncate">{space.name}</span>
          </button>

          <SpaceTreeRowActions
            docCount={docCount}
            isReadOnly={isReadOnly}
            menuEntries={menuEntries}
            onCreateDoc={onCreateDoc}
            space={space}
          />
        </div>
      </EntityContextMenu>

      {hasChildren && isExpanded ? (
        <SpaceTreeChildren
          activeSpaceId={activeSpaceId}
          contextHandlers={contextHandlers}
          depth={depth + 1}
          dragSpaceState={dragSpaceState}
          dropTargetSpace={dropTargetSpace}
          expandedSpaceIds={expandedSpaceIds}
          isReadOnly={isReadOnly}
          items={item.children}
          onDragEnd={onDragEnd}
          onDragLeave={onDragLeave}
          onDragOverTarget={onDragOverTarget}
          onDragStart={onDragStart}
          onDropSibling={onDropSibling}
          onCreateDoc={onCreateDoc}
          onSelectSpace={onSelectSpace}
          onToggleExpand={onToggleExpand}
          spaceDocCountMap={spaceDocCountMap}
        />
      ) : null}
    </div>
  );
}

export function SpaceTreeChildren(props: {
  readonly items: readonly SpaceTreeItem[];
  readonly depth: number;
  readonly activeSpaceId: SpaceTreeRowProps["activeSpaceId"];
  readonly expandedSpaceIds: SpaceTreeRowProps["expandedSpaceIds"];
  readonly spaceDocCountMap: SpaceTreeRowProps["spaceDocCountMap"];
  readonly dragSpaceState: SpaceTreeRowProps["dragSpaceState"];
  readonly dropTargetSpace: SpaceTreeRowProps["dropTargetSpace"];
  readonly isReadOnly: boolean;
  readonly contextHandlers: SpaceTreeRowProps["contextHandlers"];
  readonly onToggleExpand: SpaceTreeRowProps["onToggleExpand"];
  readonly onSelectSpace: SpaceTreeRowProps["onSelectSpace"];
  readonly onCreateDoc: SpaceTreeRowProps["onCreateDoc"];
  readonly onDragStart: SpaceTreeRowProps["onDragStart"];
  readonly onDragEnd: SpaceTreeRowProps["onDragEnd"];
  readonly onDragLeave: SpaceTreeRowProps["onDragLeave"];
  readonly onDragOverTarget: SpaceTreeRowProps["onDragOverTarget"];
  readonly onDropSibling: SpaceTreeRowProps["onDropSibling"];
}): React.ReactElement {
  return (
    <>
      {props.items.map((item) => (
        <SpaceTreeRow
          activeSpaceId={props.activeSpaceId}
          contextHandlers={props.contextHandlers}
          depth={props.depth}
          dragSpaceState={props.dragSpaceState}
          dropTargetSpace={props.dropTargetSpace}
          expandedSpaceIds={props.expandedSpaceIds}
          isReadOnly={props.isReadOnly}
          item={item}
          key={item.space.id}
          onCreateDoc={props.onCreateDoc}
          onDragEnd={props.onDragEnd}
          onDragLeave={props.onDragLeave}
          onDragOverTarget={props.onDragOverTarget}
          onDragStart={props.onDragStart}
          onDropSibling={props.onDropSibling}
          onSelectSpace={props.onSelectSpace}
          onToggleExpand={props.onToggleExpand}
          siblings={props.items}
          spaceDocCountMap={props.spaceDocCountMap}
        />
      ))}
    </>
  );
}
