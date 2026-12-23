import {
  AGENDA_COLOR_MODES,
  type AgendaColorMode,
  type ProjectId,
  type SpaceId,
  type TaskPriority,
  PROPERTY_OPTION_COLORS,
} from "@inkade/core";
import { SEMANTIC_HUES, SEMANTIC_PALETTE, type SemanticHue } from "@inkade/ui";

/**
 * Calendar pill accents for the three supported task color modes.
 *
 * FullCalendar v7 writes the resolved value onto `--fc-event-color`, and
 * `packages/ui/src/theme/fullcalendar.css` tints the pill by mixing that accent into `--card`.
 * Values are therefore plain CSS colors (the L1 semantic palette), never Tailwind classes.
 */
const PRIORITY_HUE: Readonly<Record<TaskPriority, SemanticHue>> = {
  p1: PROPERTY_OPTION_COLORS.byKey.Rose,
  p2: PROPERTY_OPTION_COLORS.byKey.Amber,
  p3: PROPERTY_OPTION_COLORS.byKey.Blue,
  p4: PROPERTY_OPTION_COLORS.byKey.Slate,
  none: PROPERTY_OPTION_COLORS.byKey.Indigo,
};

function hashString(value: string): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619) >>> 0;
  }
  return hash;
}

/** Stable hue for a Space/Project id: the same entity always paints the same accent. */
export function hueForEntityId(entityId: string | null | undefined): SemanticHue {
  if (!entityId) return PROPERTY_OPTION_COLORS.byKey.Indigo;
  return SEMANTIC_HUES[hashString(entityId) % SEMANTIC_HUES.length] ?? "indigo";
}

export interface AgendaAccentInput {
  readonly mode: AgendaColorMode;
  /** Fallback hue source when the active mode has no entity (e.g. a task without a project). */
  readonly taskId: string;
  readonly spaceId: SpaceId | null | undefined;
  readonly projectId: ProjectId | null | undefined;
  readonly priority: TaskPriority | null | undefined;
}

function resolveAgendaHue(input: AgendaAccentInput): SemanticHue {
  if (input.mode === AGENDA_COLOR_MODES.byKey.Priority) {
    return PRIORITY_HUE[input.priority ?? "none"] ?? "indigo";
  }
  if (input.mode === AGENDA_COLOR_MODES.byKey.Project) {
    return input.projectId ? hueForEntityId(input.projectId) : hueForEntityId(input.spaceId ?? input.taskId);
  }
  return input.spaceId ? hueForEntityId(input.spaceId) : hueForEntityId(input.taskId);
}

/** Resolved CSS accent for a task pill under the active color mode. */
export function resolveAgendaAccent(input: AgendaAccentInput): string {
  return SEMANTIC_PALETTE[resolveAgendaHue(input)].oklchBase;
}

/**
 * Accent swatches offered for external ICS calendars. The subscription API validates `#RRGGBB`,
 * so these are the palette's sRGB equivalents (never oklch strings).
 */
export const AGENDA_SUBSCRIPTION_COLORS: readonly string[] = [
  "#6366f1",
  "#3b82f6",
  "#14b8a6",
  "#10b981",
  "#f59e0b",
  "#f97316",
  "#f43f5e",
  "#8b5cf6",
] as const;
