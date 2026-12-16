import type React from "react";
import { getWorkspaceShortcutChord } from "./workspace-shortcuts-registry.ts";

export type EntityActionGroup = "primary" | "secondary" | "share" | "danger";

export interface EntityActionItemSpec {
  readonly kind: "item";
  readonly id: string;
  readonly label: string;
  readonly icon?: React.ReactNode | undefined;
  /** Registered shortcut spec ID in `workspace-shortcuts-registry.ts` (prevents phantom hints). */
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

/** Resolves a registered chord from `workspace-shortcuts-registry.ts`; returns empty string if unset. */
export function resolveEntityActionShortcut(entry: Pick<EntityActionItemSpec, "shortcutId">): string {
  return entry.shortcutId ? getWorkspaceShortcutChord(entry.shortcutId) : "";
}
