import type React from "react";
import { formatAppHotkeyChord } from "./app-hotkeys.ts";

export type EntityActionGroup = "primary" | "secondary" | "share" | "danger";

export interface EntityActionItemSpec {
  readonly kind: "item";
  readonly id: string;
  readonly label: string;
  readonly icon?: React.ReactNode | undefined;
  /** Registered shortcut ID in `app-hotkeys.ts` (`APP_HOTKEYS` or read-only hints). */
  readonly shortcutId?: string | undefined;
  readonly group?: EntityActionGroup | undefined;
  readonly checked?: boolean | undefined;
  readonly variant?: "default" | "destructive" | undefined;
  readonly disabled?: boolean | undefined;
  readonly testId?: string | undefined;
  readonly onSelect: () => void;
}

export interface EntityActionSubSpec {
  readonly kind: "sub";
  readonly id: string;
  readonly label: string;
  readonly icon?: React.ReactNode | undefined;
  readonly group?: EntityActionGroup | undefined;
  readonly disabled?: boolean | undefined;
  readonly items: readonly EntityActionSpec[];
}

export interface EntityActionGroupSpec {
  readonly kind: "group";
  readonly id: string;
  readonly label?: string | undefined;
  readonly items: readonly EntityActionSpec[];
}

export interface EntityActionSeparatorSpec {
  readonly kind: "separator";
  readonly id: string;
}

export type EntityActionSpec =
  | EntityActionItemSpec
  | EntityActionSubSpec
  | EntityActionGroupSpec
  | EntityActionSeparatorSpec;

/** Resolves a registered chord from `APP_HOTKEYS` or `EDITOR_AND_NATIVE_SHORTCUT_HINTS`; returns empty string if unset. */
export function resolveEntityActionShortcut(
  entry: Pick<EntityActionItemSpec, "shortcutId">,
  options?: Parameters<typeof formatAppHotkeyChord>[1],
): string {
  return entry.shortcutId ? formatAppHotkeyChord(entry.shortcutId, options) : "";
}
