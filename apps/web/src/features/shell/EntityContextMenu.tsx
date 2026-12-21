import {
  Button,
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuGroup,
  ContextMenuGroupLabel,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubPopup,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  Kbd,
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "@inkade/ui";
import { MoreHorizontalIcon } from "@inkade/ui/icons";
import { useAppHotkeys, useDefaultHotkeysOptions } from "@tanstack/react-hotkeys";
import { cloneElement, useState } from "react";
import type React from "react";
import { isAppHotkeyId } from "./app-hotkeys.ts";
import {
  type EntityActionGroupSpec,
  type EntityActionItemSpec,
  type EntityActionSpec,
  type EntityActionSubSpec,
  resolveEntityActionShortcut,
} from "./entity-actions.ts";

function EntityActionShortcutKbd({
  shortcutId,
  surface,
}: {
  readonly shortcutId?: string | undefined;
  readonly surface: EntityActionMenuSurface;
}): React.ReactNode {
  const appHotkeys = useAppHotkeys();
  const { platform } = useDefaultHotkeysOptions();
  if (!shortcutId) return null;
  const chord = resolveEntityActionShortcut(
    { shortcutId },
    {
      platform,
      customHotkeys: isAppHotkeyId(shortcutId)
        ? { [shortcutId]: appHotkeys[shortcutId].hotkey }
        : undefined,
    },
  );
  if (!chord) return null;
  return surface === "menu" ? (
    <MenuShortcut>
      <Kbd>{chord}</Kbd>
    </MenuShortcut>
  ) : (
    <ContextMenuShortcut>
      <Kbd>{chord}</Kbd>
    </ContextMenuShortcut>
  );
}

export type EntityContextMenuEntry = EntityActionSpec;
export type EntityActionMenuSurface = "context" | "menu";

export interface EntityContextMenuProps {
  readonly items: readonly EntityActionSpec[];
  readonly disabled?: boolean | undefined;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly alignOffset?: number | undefined;
  readonly side?: "top" | "right" | "bottom" | "left" | undefined;
  readonly sideOffset?: number | undefined;
  readonly collisionPadding?: number | undefined;
  readonly popupClassName?: string | undefined;
  readonly triggerRender?: React.ReactElement | undefined;
  readonly children: React.ReactNode;
}

function renderContextItem(entry: EntityActionItemSpec): React.ReactNode {
  if (entry.checked !== undefined) {
    return (
      <ContextMenuCheckboxItem
        checked={entry.checked}
        closeOnClick
        {...(entry.disabled ? { disabled: true } : {})}
        {...(entry.testId ? { "data-testid": entry.testId } : {})}
        key={entry.id}
        onCheckedChange={() => entry.onSelect()}
      >
        {entry.icon}
        <span className="flex-1 truncate">{entry.label}</span>
        <EntityActionShortcutKbd shortcutId={entry.shortcutId} surface="context" />
      </ContextMenuCheckboxItem>
    );
  }
  return (
    <ContextMenuItem
      {...(entry.disabled ? { disabled: true } : {})}
      {...(entry.testId ? { "data-testid": entry.testId } : {})}
      key={entry.id}
      onClick={entry.onSelect}
      variant={entry.variant}
    >
      {entry.icon}
      <span className="flex-1 truncate">{entry.label}</span>
      <EntityActionShortcutKbd shortcutId={entry.shortcutId} surface="context" />
    </ContextMenuItem>
  );
}

function renderMenuItem(entry: EntityActionItemSpec): React.ReactNode {
  if (entry.checked !== undefined) {
    return (
      <MenuCheckboxItem
        checked={entry.checked}
        closeOnClick
        {...(entry.disabled ? { disabled: true } : {})}
        {...(entry.testId ? { "data-testid": entry.testId } : {})}
        key={entry.id}
        onCheckedChange={() => entry.onSelect()}
      >
        {entry.icon}
        <span className="flex-1 truncate">{entry.label}</span>
        <EntityActionShortcutKbd shortcutId={entry.shortcutId} surface="menu" />
      </MenuCheckboxItem>
    );
  }
  return (
    <MenuItem
      {...(entry.disabled ? { disabled: true } : {})}
      {...(entry.testId ? { "data-testid": entry.testId } : {})}
      key={entry.id}
      onClick={entry.onSelect}
      variant={entry.variant}
    >
      {entry.icon}
      <span className="flex-1 truncate">{entry.label}</span>
      <EntityActionShortcutKbd shortcutId={entry.shortcutId} surface="menu" />
    </MenuItem>
  );
}

function renderActionSub(
  entry: EntityActionSubSpec,
  surface: EntityActionMenuSurface,
): React.ReactNode {
  if (entry.items.length === 0) return null;
  if (surface === "menu") {
    return (
      <MenuSub key={entry.id}>
        <MenuSubTrigger {...(entry.disabled ? { disabled: true } : {})}>
          {entry.icon}
          <span>{entry.label}</span>
        </MenuSubTrigger>
        <MenuSubPopup>{renderEntityActionEntries(entry.items, "menu")}</MenuSubPopup>
      </MenuSub>
    );
  }
  return (
    <ContextMenuSub key={entry.id}>
      <ContextMenuSubTrigger {...(entry.disabled ? { disabled: true } : {})}>
        {entry.icon}
        <span>{entry.label}</span>
      </ContextMenuSubTrigger>
      <ContextMenuSubPopup>{renderEntityActionEntries(entry.items, "context")}</ContextMenuSubPopup>
    </ContextMenuSub>
  );
}

function renderActionGroup(entry: EntityActionGroupSpec, surface: EntityActionMenuSurface): React.ReactNode {
  if (entry.items.length === 0) return null;
  if (surface === "menu") {
    return (
      <MenuGroup key={entry.id}>
        {entry.label ? <MenuGroupLabel>{entry.label}</MenuGroupLabel> : null}
        {renderEntityActionEntries(entry.items, "menu")}
      </MenuGroup>
    );
  }
  return (
    <ContextMenuGroup key={entry.id}>
      {entry.label ? <ContextMenuGroupLabel>{entry.label}</ContextMenuGroupLabel> : null}
      {renderEntityActionEntries(entry.items, "context")}
    </ContextMenuGroup>
  );
}

/**
 * Single shared declarative menu renderer driving right-click `ContextMenu`, inline `···` `Menu`,
 * and header overflow `Menu` without duplicating JSX renderers.
 */
export function renderEntityActionEntries(
  entries: readonly EntityActionSpec[],
  surface: EntityActionMenuSurface = "context",
): React.ReactNode {
  return entries.map((entry) => {
    if (entry.kind === "separator") {
      return surface === "menu" ? (
        <MenuSeparator key={entry.id} />
      ) : (
        <ContextMenuSeparator key={entry.id} />
      );
    }
    if (entry.kind === "group") return renderActionGroup(entry, surface);
    if (entry.kind === "sub") return renderActionSub(entry, surface);
    return surface === "menu" ? renderMenuItem(entry) : renderContextItem(entry);
  });
}

/**
 * Unified declarative right-click Context Menu for list rows, board cards, inbox items,
 * projects, trash rows, graph nodes, and sidebar items.
 */
export function EntityContextMenu({
  items,
  disabled = false,
  open,
  onOpenChange,
  align,
  alignOffset,
  side,
  sideOffset,
  collisionPadding,
  popupClassName,
  triggerRender,
  children,
}: EntityContextMenuProps): React.ReactElement {
  if (disabled || (open === undefined && items.length === 0)) {
    return triggerRender ? cloneElement(triggerRender, undefined, children) : <>{children}</>;
  }

  return (
    <ContextMenu
      {...(open !== undefined ? { open } : {})}
      {...(onOpenChange ? { onOpenChange } : {})}
    >
      {triggerRender ? (
        <ContextMenuTrigger render={triggerRender}>{children}</ContextMenuTrigger>
      ) : (
        <ContextMenuTrigger className="contents">{children}</ContextMenuTrigger>
      )}
      <ContextMenuPopup
        {...(align !== undefined ? { align } : {})}
        {...(alignOffset !== undefined ? { alignOffset } : {})}
        {...(side !== undefined ? { side } : {})}
        {...(sideOffset !== undefined ? { sideOffset } : {})}
        {...(collisionPadding !== undefined ? { collisionPadding } : {})}
        className={popupClassName ?? "min-w-52"}
      >
        {renderEntityActionEntries(items, "context")}
      </ContextMenuPopup>
    </ContextMenu>
  );
}

export interface EntityMoreActionsMenuProps {
  readonly items: readonly EntityActionSpec[];
  readonly label: string;
  readonly testId?: string | undefined;
  readonly size?: "icon-xs" | "icon-sm" | undefined;
  readonly variant?: "ghost" | "outline" | undefined;
  readonly triggerClassName?: string | undefined;
  readonly popupClassName?: string | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly stopPropagation?: boolean | undefined;
  readonly touchExpand?: boolean | undefined;
  readonly disabled?: boolean | undefined;
}

/**
 * Shared inline/header `···` overflow menu backed by the exact same `EntityActionSpec[]` renderer.
 */
export function EntityMoreActionsMenu({
  items,
  label,
  testId,
  size = "icon-xs",
  variant = "ghost",
  triggerClassName,
  popupClassName,
  align = "end",
  stopPropagation = false,
  touchExpand = false,
  disabled = false,
}: EntityMoreActionsMenuProps): React.ReactElement | null {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;

  return (
    <Menu
      onOpenChange={(nextOpen) => {
        if (!disabled) setOpen(nextOpen);
      }}
      open={disabled ? false : open}
    >
      <MenuTrigger
        disabled={disabled}
        render={
          <Button
            aria-label={label}
            {...(triggerClassName ? { className: triggerClassName } : {})}
            data-testid={testId}
            {...(touchExpand ? { "data-touch-expand": "true" } : {})}
            disabled={disabled}
            onClick={stopPropagation ? (event) => event.stopPropagation() : undefined}
            size={size}
            title={label}
            type="button"
            variant={variant}
          />
        }
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align={align} {...(popupClassName ? { className: popupClassName } : {})}>
        {renderEntityActionEntries(items, "menu")}
      </MenuPopup>
    </Menu>
  );
}

export interface EntityAnchoredMenuProps {
  readonly anchor: { readonly x: number; readonly y: number } | null;
  readonly items: readonly EntityActionSpec[];
  readonly testId?: string | undefined;
  readonly onClose: () => void;
}

/**
 * Shared cursor-anchored popup menu for canvas surfaces (e.g. Sigma Graph nodes) where
 * native DOM `onContextMenu` cannot wrap individual WebGL vertices.
 */
export function EntityAnchoredMenu({
  anchor,
  items,
  testId,
  onClose,
}: EntityAnchoredMenuProps): React.ReactElement | null {
  if (!anchor || items.length === 0) return null;

  return (
    <Menu
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      open
    >
      <MenuTrigger
        nativeButton={false}
        render={
          <span
            aria-hidden="true"
            className="pointer-events-none fixed size-px"
            style={{ left: `${anchor.x}px`, top: `${anchor.y}px` }}
          />
        }
      />
      <MenuPopup align="start" className="min-w-48" data-testid={testId} side="bottom" sideOffset={2}>
        {renderEntityActionEntries(items, "menu")}
      </MenuPopup>
    </Menu>
  );
}
