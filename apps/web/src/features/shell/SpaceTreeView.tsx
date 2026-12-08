import type { Space, SpaceId } from "@inkade/core";
import { useInkadeSpaces, useInkadeWorkspaceSummary } from "@inkade/sdk/react";
import { cn, GlideHighlight } from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";
import { useReadOnlyMode } from "./embed-host-bridge.ts";
import { buildSpaceHierarchy, type SpaceTreeItem } from "./space-hierarchy.ts";
import { SpaceTreeBranch } from "./space-tree/SpaceTreeBranch.tsx";
import { useSpaceTreeInteraction } from "./space-tree/useSpaceTreeInteraction.ts";

export { buildSpaceHierarchy, type SpaceTreeItem };

export interface SpaceTreeViewProps {
  readonly spaces?: readonly Space[] | undefined;
  readonly activeSpaceId?: string | null | undefined;
  readonly spaceDocCountMap?: ReadonlyMap<string, number> | undefined;
  readonly excludeSystemSlugs?: boolean | undefined;
  readonly onSelectSpace?: ((space: Space) => void) | undefined;
  readonly onQuickCreateDoc?: ((space: Space) => void) | undefined;
  readonly onPublishGarden?: ((space: Space) => void) | undefined;
  readonly onOpenSpaceDialog?: ((options: {
    readonly editingSpace?: Space | null | undefined;
    readonly defaultParentId?: SpaceId | null | undefined;
  }) => void) | undefined;
  readonly readonly?: boolean | undefined;
  readonly className?: string | undefined;
}

export function SpaceTreeView({
  spaces: spacesProp,
  activeSpaceId = null,
  spaceDocCountMap: docCountMapProp,
  excludeSystemSlugs = true,
  onSelectSpace,
  onQuickCreateDoc,
  onPublishGarden,
  onOpenSpaceDialog,
  readonly: readonlyProp,
  className,
}: SpaceTreeViewProps = {}): React.ReactElement {
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const spacesQuery = useInkadeSpaces({ enabled: spacesProp === undefined });
  const summaryQuery = useInkadeWorkspaceSummary({ enabled: docCountMapProp === undefined });

  const spaces = useMemo(
    () => spacesProp ?? spacesQuery.data ?? [],
    [spacesProp, spacesQuery.data],
  );

  const spaceDocCountMap = useMemo(() => {
    if (docCountMapProp) return docCountMapProp;
    const map = new Map<string, number>();
    for (const entry of summaryQuery.data?.spaces ?? []) {
      map.set(entry.spaceId, entry.activeCount);
    }
    return map;
  }, [docCountMapProp, summaryQuery.data]);

  const spaceTree = useMemo(
    () =>
      buildSpaceHierarchy(
        excludeSystemSlugs
          ? spaces.filter((s) => s.slug !== "daily" && s.slug !== "inbox")
          : spaces,
      ),
    [excludeSystemSlugs, spaces],
  );

  const { expandedSpaceIds, dragSpaceState, dropTargetSpace, callbacks } = useSpaceTreeInteraction({
    isReadOnly,
    onSelectSpace,
    onQuickCreateDoc,
    onPublishGarden,
    onOpenSpaceDialog,
  });

  return (
    <GlideHighlight
      className={cn("flex flex-col gap-0.5", className)}
      highlightClassName="rounded-md bg-sidebar-accent/75"
      mode="pointer"
    >
      <SpaceTreeBranch
        activeSpaceId={activeSpaceId}
        callbacks={callbacks}
        dragSpaceState={dragSpaceState}
        dropTargetSpace={dropTargetSpace}
        expandedSpaceIds={expandedSpaceIds}
        isReadOnly={isReadOnly}
        items={spaceTree}
        spaceDocCountMap={spaceDocCountMap}
      />
    </GlideHighlight>
  );
}
