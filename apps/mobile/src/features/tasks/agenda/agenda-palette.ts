/**
 * Skin-safe colour composition for native Agenda pills.
 *
 * Inkade skins ship opaque semantic colours, and React Native has no `color-mix()`, so
 * translucent surfaces are derived with plain hex -> rgba math. This keeps every skin
 * composable without hardcoded rgba literals or a left-edge stripe.
 */
import type { TaskPriority } from "@inkade/core";
import type { MobileTheme } from "../../../theme/tokens.ts";
import { TASK_PRIORITIES } from "@inkade/core";

function expandHexPair(value: string): string {
  return value.length === 1 ? `${value}${value}` : value;
}

/** Converts `#RGB` / `#RRGGBB` / `#RRGGBBAA` into an `rgba()` string (non-hex passes through). */
export function withAlpha(color: string, alpha: number): string {
  const raw = color.trim();
  const hex = raw.startsWith("#") ? raw.slice(1) : "";
  if (hex.length !== 3 && hex.length !== 6 && hex.length !== 8) return raw;
  const expanded =
    hex.length === 3
      ? [...hex].map(expandHexPair).join("")
      : hex;
  const red = Number.parseInt(expanded.slice(0, 2), 16);
  const green = Number.parseInt(expanded.slice(2, 4), 16);
  const blue = Number.parseInt(expanded.slice(4, 6), 16);
  if (Number.isNaN(red) || Number.isNaN(green) || Number.isNaN(blue)) return raw;
  const clamped = Math.max(0, Math.min(1, alpha));
  return `rgba(${red}, ${green}, ${blue}, ${clamped})`;
}

/** Priority dot / tint accent for owned task blocks. */
export function resolveAgendaTaskAccent(
  priority: TaskPriority,
  completed: boolean,
  theme: MobileTheme,
): string {
  if (completed) return theme.colors.recessedForeground;
  if (priority === TASK_PRIORITIES.byKey.P1) return theme.colors.todayFlag;
  if (priority === TASK_PRIORITIES.byKey.P2) return theme.colors.warning;
  if (priority === TASK_PRIORITIES.byKey.P3) return theme.colors.actionTint;
  return theme.colors.statusIconForeground;
}

/** External events stay muted but recognizably tied to their calendar colour. */
export function resolveAgendaExternalAccent(color: string, theme: MobileTheme): string {
  return color.trim().length > 0 ? color : theme.colors.mutedForeground;
}
