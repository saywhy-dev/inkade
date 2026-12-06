import {
  ACCENT_PRESETS,
  type AccentPreset,
  parseQuickTaskSyntax,
  type Space,
  type SurfaceTheme,
} from "@inkade/core";
import type { InkadeTranslationSchema, useInkadeTranslation } from "@inkade/i18n";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { InboxIcon } from "@solar-icons/react/linear/inbox";
import { MoonIcon } from "@solar-icons/react/linear/moon";
import { PaletteIcon } from "@solar-icons/react/linear/palette";
import { SunIcon } from "@solar-icons/react/linear/sun";
import type { useNavigate } from "@tanstack/react-router";
import type { ParsedSuperCommandQuery } from "../../features/shell/super-command-parser.ts";
import type { WorkspaceNavId, WorkspaceNavItemSpec } from "../../features/shell/workspace-commands.ts";
import { getAccentLabels } from "../shell/domain-labels.ts";
import { WORKSPACE_NAV_ROUTE_MAP } from "../shell/route-meta-resolver.ts";
import { WorkspaceNavIcon } from "../shell/workspace-nav-icons.tsx";
import type { CommandPaletteAction } from "./CommandPalette.tsx";

export type CommandTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];
export type CommandNavigateFn = ReturnType<typeof useNavigate>;

type CommandNavTranslationKey =
  | `command.${keyof InkadeTranslationSchema["command"]}`
  | "graph.shortcutNav"
  | "graph.subtitle"
  | "common.trash"
  | "trash.emptyDesc";

interface NavCommandDescriptor {
  readonly labelKey: CommandNavTranslationKey;
  readonly descriptionKey: CommandNavTranslationKey;
  readonly keywords: readonly string[];
}

export const NAV_COMMAND_DESCRIPTORS: Readonly<Record<WorkspaceNavId, NavCommandDescriptor>> = {
  daily: {
    labelKey: "command.goDailyLabel",
    descriptionKey: "command.goDailyDesc",
    keywords: ["daily", "today", "outline"],
  },
  tasks: {
    labelKey: "command.goTasksLabel",
    descriptionKey: "command.goTasksDesc",
    keywords: ["tasks", "todo", "overdue"],
  },
  inbox: {
    labelKey: "command.goInboxLabel",
    descriptionKey: "command.goInboxDesc",
    keywords: ["inbox", "clip"],
  },
  library: {
    labelKey: "command.goLibraryLabel",
    descriptionKey: "command.goLibraryDesc",
    keywords: ["library", "article", "spaces"],
  },
  threads: {
    labelKey: "command.goThreadsLabel",
    descriptionKey: "command.goThreadsDesc",
    keywords: ["threads", "ade", "agent", "mcp", "bindings"],
  },
  ask: {
    labelKey: "command.goAskLabel",
    descriptionKey: "command.goAskDesc",
    keywords: ["ask", "inkade", "rag", "orama", "citations"],
  },
  graph: {
    labelKey: "graph.shortcutNav",
    descriptionKey: "graph.subtitle",
    keywords: ["graph", "webgl", "links", "knowledge", "图谱"],
  },
  connect: {
    labelKey: "command.goConnectLabel",
    descriptionKey: "command.goConnectDesc",
    keywords: ["connect", "mcp", "claude", "cursor", "codex", "opencode", "pack"],
  },
  trash: {
    labelKey: "common.trash",
    descriptionKey: "trash.emptyDesc",
    keywords: ["trash", "restore", "purge", "deleted"],
  },
  settings: {
    labelKey: "command.goSettingsLabel",
    descriptionKey: "command.goSettingsDesc",
    keywords: ["settings", "token", "mcp", "scope", "export", "zip"],
  },
};

export function buildCommandNavAction(
  spec: WorkspaceNavItemSpec,
  t: CommandTranslateFn,
  navigate: CommandNavigateFn,
): CommandPaletteAction {
  const descriptor = NAV_COMMAND_DESCRIPTORS[spec.id];
  const to = WORKSPACE_NAV_ROUTE_MAP[spec.id];
  return {
    id: `go-${spec.id}`,
    label: t(descriptor.labelKey),
    description: t(descriptor.descriptionKey),
    shortcut: spec.chord,
    icon: <WorkspaceNavIcon className="size-4" iconKey={spec.iconKey} />,
    keywords: [...descriptor.keywords],
    onSelect: () => void navigate({ to }),
  };
}

export function buildContextualCommandActions(params: {
  readonly t: CommandTranslateFn;
  readonly navigate: CommandNavigateFn;
  readonly todoQuickAddText: string | null;
  readonly detectedClipUrl: string | null;
  readonly parsedLive: ParsedSuperCommandQuery;
  readonly defaultArticleSpace: Space | null;
  readonly todayDate: string;
  readonly searchIsFetching: boolean;
  readonly filteredSearchHitsCount: number;
  readonly filteredRecentDocsCount: number;
  readonly onCreateTodo: (text: string) => void;
  readonly onCreateArticle: (title: string) => void;
}): CommandPaletteAction[] {
  const {
    t,
    navigate,
    todoQuickAddText,
    detectedClipUrl,
    parsedLive,
    defaultArticleSpace,
    todayDate,
    searchIsFetching,
    filteredSearchHitsCount,
    filteredRecentDocsCount,
    onCreateTodo,
    onCreateArticle,
  } = params;
  const items: CommandPaletteAction[] = [];

  if (todoQuickAddText) {
    const parsedTodo = parseQuickTaskSyntax(todoQuickAddText, new Date(`${todayDate}T12:00:00`));
    const previewParts: string[] = [];
    if (parsedTodo?.priority && parsedTodo.priority !== "none") {
      previewParts.push(parsedTodo.priority.toUpperCase());
    }
    if (parsedTodo?.scheduledDate) previewParts.push(parsedTodo.scheduledDate);
    if (parsedTodo?.durationMin) previewParts.push(`${parsedTodo.durationMin}m`);
    if (parsedTodo?.recurrenceRule) previewParts.push(parsedTodo.recurrenceRule);
    const baseDesc = t("command.todoQuickAddDesc");
    items.push({
      id: `add-todo:${todoQuickAddText}`,
      label: t("command.todoQuickAddLabel", { title: parsedTodo?.title || todoQuickAddText }),
      description: previewParts.length > 0 ? `${baseDesc} · ${previewParts.join(" · ")}` : baseDesc,
      icon: <CheckSquareIcon className="size-4 text-primary" />,
      alwaysShow: true,
      onSelect: () => onCreateTodo(todoQuickAddText),
    });
  }

  if (detectedClipUrl) {
    items.push({
      id: `clip-url-inbox:${detectedClipUrl}`,
      label: t("command.clipUrlInboxFallbackLabel"),
      description: t("command.clipUrlInboxFallbackDesc", { url: detectedClipUrl }),
      icon: <InboxIcon className="size-4 text-muted-foreground" />,
      alwaysShow: true,
      onSelect: () => void navigate({ to: "/inbox", search: { url: detectedClipUrl } }),
    });
  }

  if (parsedLive.naturalDate) {
    const targetDate = parsedLive.naturalDate.date;
    items.push({
      id: `jump-date:${targetDate}`,
      label: t("command.jumpDateLabel", { date: targetDate }),
      description: t("command.jumpDateDesc", { date: targetDate }),
      icon: <CalendarIcon className="size-4 text-amber-600 dark:text-warning" />,
      alwaysShow: true,
      onSelect: () => void navigate({ to: "/daily/$date", params: { date: targetDate } }),
    });
  }

  const canCreateArticle =
    !todoQuickAddText &&
    parsedLive.textQuery.length > 0 &&
    !detectedClipUrl &&
    !parsedLive.naturalDate &&
    !searchIsFetching &&
    filteredSearchHitsCount === 0 &&
    filteredRecentDocsCount === 0;
  if (canCreateArticle) {
    items.push({
      id: `create-article:${parsedLive.textQuery}`,
      label: t("command.createArticleFromQueryLabel", { title: parsedLive.textQuery }),
      description: t("command.createArticleFromQueryDesc", {
        space: defaultArticleSpace?.name ?? t("nav.library"),
      }),
      icon: <FileTextIcon className="size-4 text-primary" />,
      alwaysShow: true,
      onSelect: () => onCreateArticle(parsedLive.textQuery),
    });
  }

  return items;
}

export function buildAppearanceCommandActions(params: {
  readonly t: CommandTranslateFn;
  readonly effectiveTheme: "light" | "dark";
  readonly surfaceTheme: SurfaceTheme;
  readonly accent: AccentPreset;
  readonly setSurfaceTheme: (next: SurfaceTheme) => void;
  readonly setAccent: (next: AccentPreset) => void;
  readonly onToggleTheme: () => void;
}): CommandPaletteAction[] {
  const { t, effectiveTheme, surfaceTheme, accent, setSurfaceTheme, setAccent, onToggleTheme } = params;
  const accentLabels = getAccentLabels(t, "command");
  const surfaceItems: CommandPaletteAction[] = [
    { id: "surface-light", label: t("command.switchToLightLabel"), description: t("command.toggleThemeDesc"), icon: <SunIcon className="size-4" />, keywords: ["theme", "surface", "light", "bright"], onSelect: () => setSurfaceTheme("light") },
    { id: "surface-light-dimmed", label: t("command.switchToLightDimmedLabel"), description: t("command.toggleThemeDesc"), icon: <SunIcon className="size-4 opacity-75" />, keywords: ["theme", "surface", "dimmed", "light", "soft", "warm"], onSelect: () => setSurfaceTheme("light-dimmed") },
    { id: "surface-dark", label: t("command.switchToDarkLabel"), description: t("command.toggleThemeDesc"), icon: <MoonIcon className="size-4" />, keywords: ["theme", "surface", "dark"], onSelect: () => setSurfaceTheme("dark") },
    { id: "surface-dark-dimmed", label: t("command.switchToDarkDimmedLabel"), description: t("command.toggleThemeDesc"), icon: <MoonIcon className="size-4 opacity-75" />, keywords: ["theme", "surface", "dimmed", "dark", "slate"], onSelect: () => setSurfaceTheme("dark-dimmed") },
  ].filter(
    (item) =>
      item.id !== `surface-${surfaceTheme}` &&
      item.id !== (effectiveTheme === "dark" ? "surface-light" : "surface-dark"),
  );

  return [
    {
      id: "toggle-theme",
      label: effectiveTheme === "dark" ? t("command.switchToLightLabel") : t("command.switchToDarkLabel"),
      description: t("command.toggleThemeDesc"),
      icon: effectiveTheme === "dark" ? <SunIcon className="size-4" /> : <MoonIcon className="size-4" />,
      keywords: ["theme", "dark", "light", surfaceTheme],
      onSelect: onToggleTheme,
    },
    ...surfaceItems,
    ...ACCENT_PRESETS.filter((preset) => preset !== accent).map((preset) => ({
      id: `accent:${preset}`,
      label: accentLabels[preset],
      description: t("command.accentActionDesc"),
      icon: <PaletteIcon className="size-4" />,
      keywords: ["accent", "color", "theme", preset],
      onSelect: () => setAccent(preset),
    })),
  ];
}
