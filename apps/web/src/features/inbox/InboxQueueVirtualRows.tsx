import { GlideHighlight } from "@inkade/ui";
import type React from "react";
import { InboxQueueRowItem } from "./InboxQueueRowItem.tsx";
import type { InboxQueuePaneProps } from "./InboxQueuePane.tsx";
import type { UnifiedInboxItem } from "./types.ts";

export interface InboxQueueVirtualRowsProps {
  readonly props: InboxQueuePaneProps;
  readonly items: readonly UnifiedInboxItem[];
  readonly totalSize: number;
  readonly virtualRows: readonly { readonly index: number; readonly start: number }[];
  readonly measureElement: (element: HTMLElement | null) => void;
}

/**
 * Virtualised queue body. Rows are absolutely positioned by the virtualizer, so the highlight
 * overlay owns the height while each row only carries its own `start` offset.
 */
export function InboxQueueVirtualRows({
  props,
  items,
  totalSize,
  virtualRows,
  measureElement,
}: InboxQueueVirtualRowsProps): React.ReactElement {
  const { exitingItemIds, onSelectItem, selectedItemId } = props;

  return (
    <GlideHighlight
      className="relative w-full"
      highlightClassName="rounded-md bg-muted/45"
      mode="pointer"
      style={{ height: `${totalSize}px` }}
    >
      {virtualRows.map((virtualRow) => {
        const item = items[virtualRow.index];
        if (!item) return null;
        return (
          <InboxQueueRowItem
            index={virtualRow.index}
            isExiting={exitingItemIds.has(item.id)}
            isSelected={selectedItemId === item.id}
            item={item}
            key={item.id}
            measureElement={measureElement}
            onConvertToArticle={props.onConvertToArticleItem}
            onCustomSnooze={props.onCustomSnoozeItem}
            onDismiss={props.onDismissItem}
            onDispatchAde={props.onDispatchAdeItem}
            onMoveToSpace={props.onMoveToSpaceItem}
            onOpenDocument={props.onOpenItemDocument}
            onOpenThreads={props.onOpenThreadsItem}
            onSelectItem={onSelectItem}
            onSnooze={props.onSnoozeItem}
            onToggleUnread={props.onToggleUnreadItem}
            onTrash={props.onTrashItem}
            onWakeUp={props.onWakeUpItem}
            start={virtualRow.start}
            targetSpaces={props.targetSpaces}
          />
        );
      })}
    </GlideHighlight>
  );
}
