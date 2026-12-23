import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import { useLocalFirstSpaceMutations } from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAppNavigation } from "../navigation.ts";
import { inkadeNotifier } from "../notifier.ts";
import { useWorkspaceShellStore } from "../workspace-shell-store.ts";
import { computeSiblingSpaceReorder } from "./space-tree-reorder.ts";
import type {
  DragSpaceState,
  DropTargetSpace,
  SpaceTreeRowCallbacks,
} from "./space-tree-types.ts";
import { DOCUMENT_KINDS } from "@inkade/core";

export interface UseSpaceTreeInteractionOptions {
  readonly isReadOnly: boolean;
  readonly onSelectSpace?: ((space: Space) => void) | undefined;
  readonly onQuickCreateDoc?: ((space: Space) => void) | undefined;
  readonly onPublishGarden?: ((space: Space) => void) | undefined;
  readonly onOpenSpaceDialog?: ((options: {
    readonly editingSpace?: Space | null | undefined;
    readonly defaultParentId?: SpaceId | null | undefined;
  }) => void) | undefined;
}

export function useSpaceTreeInteraction({
  isReadOnly,
  onSelectSpace,
  onQuickCreateDoc,
  onPublishGarden,
  onOpenSpaceDialog,
}: UseSpaceTreeInteractionOptions): {
  readonly expandedSpaceIds: ReadonlySet<string>;
  readonly dragSpaceState: DragSpaceState | null;
  readonly dropTargetSpace: DropTargetSpace | null;
  readonly callbacks: SpaceTreeRowCallbacks;
} {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();
  const spaceMutations = useLocalFirstSpaceMutations();

  const [expandedSpaceIds, setExpandedSpaceIds] = useState<Set<string>>(() => new Set());
  const [dragSpaceState, setDragSpaceState] = useState<DragSpaceState | null>(null);
  const [dropTargetSpace, setDropTargetSpace] = useState<DropTargetSpace | null>(null);

  const callbacks: SpaceTreeRowCallbacks = {
    onToggleExpand: (spaceId) => {
      setExpandedSpaceIds((prev) => {
        const next = new Set(prev);
        if (next.has(spaceId)) next.delete(spaceId);
        else next.add(spaceId);
        return next;
      });
    },
    onSelectSpace: (space) => {
      onSelectSpace?.(space);
      navigation.openSpace(space.id);
    },
    onCreateDoc: (space) => {
      if (isReadOnly) return;
      if (onQuickCreateDoc) {
        onQuickCreateDoc(space);
        return;
      }
      navigation.openNewDocument?.({
        spaceId: space.id,
        kind: space.defaultKind === DOCUMENT_KINDS.byKey.Outline ? "outline" : "article",
      });
    },
    onOpenSpaceDialog: (options) => {
      if (isReadOnly) return;
      if (onOpenSpaceDialog) {
        onOpenSpaceDialog(options);
        return;
      }
      if (options.editingSpace) {
        useWorkspaceShellStore.getState().openEditSpaceDialog(options.editingSpace);
      } else {
        useWorkspaceShellStore
          .getState()
          .openCreateSpaceDialog({ defaultParentId: options.defaultParentId ?? null });
      }
    },
    onPublishGarden,
    onArchiveSpace: (space) => {
      spaceMutations.archive.mutate(
        { spaceId: space.id, archived: true },
        {
          onSuccess: ({ space: archived }) => {
            inkadeNotifier.success(t("nav.spaceArchived"), archived?.name ?? space.name);
          },
          onError: (err) => inkadeNotifier.error(t("nav.spaceArchiveFailed"), err),
        },
      );
    },
    onDragStart: (space) => setDragSpaceState({ spaceId: space.id, parentId: space.parentId }),
    onDragEnd: () => {
      setDragSpaceState(null);
      setDropTargetSpace(null);
    },
    onDragLeave: (spaceId) => {
      if (dropTargetSpace?.spaceId === spaceId) setDropTargetSpace(null);
    },
    onDragOverTarget: (spaceId, position) => setDropTargetSpace({ spaceId, position }),
    onDropSibling: (siblings, draggedId, targetId, position) => {
      setDragSpaceState(null);
      setDropTargetSpace(null);
      if (isReadOnly) return;
      const plan = computeSiblingSpaceReorder(siblings, draggedId, targetId, position);
      if (!plan) return;
      queryClient.setQueryData<readonly Space[]>(inkadeQueryKeys.spaces(false), (prev) =>
        prev
          ? prev.map((s) =>
              plan.orderMap.has(s.id) ? { ...s, sortOrder: plan.orderMap.get(s.id)! } : s,
            )
          : prev,
      );
      void Promise.all(
        plan.updates.map((u) =>
          spaceMutations.upsert.mutateAsync({ spaceId: u.id, input: { sortOrder: u.sortOrder } }),
        ),
      )
        .then(() => {
          inkadeNotifier.success(t("nav.spaceReordered"));
        })
        .catch((err: unknown) => {
          void Promise.all(inkadeInvalidations.spaceChanged(queryClient));
          inkadeNotifier.error(t("nav.spaceReorderFailed"), err);
        });
    },
  };

  return { expandedSpaceIds, dragSpaceState, dropTargetSpace, callbacks };
}
