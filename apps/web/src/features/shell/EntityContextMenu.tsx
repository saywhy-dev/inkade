import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubPopup,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  Kbd,
} from "@inkade/ui";
import type React from "react";

export type EntityContextMenuEntry =
  | {
      readonly kind: "separator";
      readonly id: string;
    }
  | {
      readonly kind: "item";
      readonly id: string;
      readonly label: string;
      readonly icon?: React.ReactNode | undefined;
      readonly shortcut?: string | undefined;
      readonly variant?: "default" | "destructive" | undefined;
      readonly disabled?: boolean | undefined;
      readonly onSelect: () => void;
    }
  | {
      readonly kind: "sub";
      readonly id: string;
      readonly label: string;
      readonly icon?: React.ReactNode | undefined;
      readonly disabled?: boolean | undefined;
      readonly items: readonly EntityContextMenuEntry[];
    };

export interface EntityContextMenuProps {
  readonly items: readonly EntityContextMenuEntry[];
  readonly disabled?: boolean | undefined;
  readonly children: React.ReactNode;
}

function renderContextMenuEntries(
  entries: readonly EntityContextMenuEntry[],
): React.ReactNode {
  return entries.map((entry) => {
    if (entry.kind === "separator") {
      return <ContextMenuSeparator key={entry.id} />;
    }
    if (entry.kind === "sub") {
      if (entry.items.length === 0) return null;
      return (
        <ContextMenuSub key={entry.id}>
          <ContextMenuSubTrigger {...(entry.disabled ? { disabled: true } : {})}>
            {entry.icon}
            <span>{entry.label}</span>
          </ContextMenuSubTrigger>
          <ContextMenuSubPopup>{renderContextMenuEntries(entry.items)}</ContextMenuSubPopup>
        </ContextMenuSub>
      );
    }
    return (
      <ContextMenuItem
        {...(entry.disabled ? { disabled: true } : {})}
        className={entry.variant === "destructive" ? "text-destructive-text focus:text-destructive-text" : undefined}
        key={entry.id}
        onClick={entry.onSelect}
      >
        {entry.icon}
        <span className="flex-1 truncate">{entry.label}</span>
        {entry.shortcut ? (
          <ContextMenuShortcut>
            <Kbd>{entry.shortcut}</Kbd>
          </ContextMenuShortcut>
        ) : null}
      </ContextMenuItem>
    );
  });
}

/**
 * Unified declarative right-click Context Menu for list rows, board cards, inbox items, and sidebar
 * nodes — moves secondary/property mutations off visible surfaces into a consistent 1st/2nd-level
 * menu without altering any underlying `@inkade/ui` primitive styles.
 */
export function EntityContextMenu({
  items,
  disabled = false,
  children,
}: EntityContextMenuProps): React.ReactElement {
  if (disabled || items.length === 0) {
    return <>{children}</>;
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger className="contents">{children}</ContextMenuTrigger>
      <ContextMenuPopup className="min-w-52">{renderContextMenuEntries(items)}</ContextMenuPopup>
    </ContextMenu>
  );
}
