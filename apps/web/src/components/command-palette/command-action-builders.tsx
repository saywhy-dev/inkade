import { formatScheduledStartMin, TASK_PRIORITIES, type Space } from "@inkade/core";
import type { InkadeTranslationSchema } from "@inkade/i18n";
import {
  CalendarIcon,
  CheckSquareIcon,
  FileTextIcon,
  InboxIcon,
  PanelLeftIcon,
  SlidersHorizontalIcon,
  TranslateIcon,
} from "@inkade/ui/icons";
import type { ParsedSuperCommandQuery } from "../../features/shell/super-command-parser.ts";
import { formatAppHotkeyChord } from "../../features/shell/app-hotkeys.ts";
import type { WorkspaceNavId, WorkspaceNavItemSpec } from "../../features/shell/workspace-commands.ts";
import { WORKSPACE_NAV_ROUTE_MAP } from "../shell/route-meta-resolver.ts";
import { WorkspaceNavIcon } from "../shell/workspace-nav-icons.tsx";
import type { CommandPaletteAction } from "./CommandPalette.tsx";
import { commandKeywords, type CommandKeywordKey } from "./command-keywords.ts";
import { resolveCommandTodoIntent } from "./command-todo-intent.ts";
import type { CommandNavigateFn, CommandTranslateFn } from "./command-translate-types.ts";

export { buildAppearanceCommandActions, type AppearanceCommandActionParams } from "./command-appearance-actions.tsx";
export type { CommandNavigateFn, CommandTranslateFn } from "./command-translate-types.ts";

type CommandNavTranslationKey =
  | `command.${keyof InkadeTranslationSchema["command"]}`
  | "nav.projects"
  | "cmdk.goProjectsDesc"
  | "graph.shortcutNav"
  | "graph.subtitle"
  | "common.trash"
  | "trash.emptyDesc";

interface NavCommandDescriptor {
  readonly labelKey: CommandNavTranslationKey;
  readonly descriptionKey: CommandNavTranslationKey;
  readonly keywords: readonly string[];
  readonly keywordKeys?: readonly CommandKeywordKey[] | undefined;
}

const NAV_COMMAND_DESCRIPTORS: Readonly<Record<WorkspaceNavId, NavCommandDescriptor>> = {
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
  projects: {
    labelKey: "nav.projects",
    descriptionKey: "cmdk.goProjectsDesc",
    keywords: ["projects", "milestones", "roadmap", "项目"],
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
  graph: {
    labelKey: "graph.shortcutNav",
    descriptionKey: "graph.subtitle",
    keywords: ["graph", "webgl", "links", "knowledge"],
    keywordKeys: ["cmdk.keywordGraph"],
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
  resolveShortcut: (id: string) => string = (id) => formatAppHotkeyChord(id),
): CommandPaletteAction {
  const descriptor = NAV_COMMAND_DESCRIPTORS[spec.id];
  const to = WORKSPACE_NAV_ROUTE_MAP[spec.id];
  const shortcut =
    spec.id === "settings" || !spec.hotkeyId ? undefined : resolveShortcut(spec.hotkeyId) || undefined;
  return {
    id: `go-${spec.id}`,
    label: t(descriptor.labelKey),
    description: t(descriptor.descriptionKey),
    ...(shortcut ? { shortcut } : {}),
    icon: <WorkspaceNavIcon className="size-4" iconKey={spec.iconKey} />,
    keywords: [
      ...descriptor.keywords,
      ...(descriptor.keywordKeys ? commandKeywords(t, ...descriptor.keywordKeys) : []),
    ],
    onSelect: () => void navigate({ to }),
  };
}

export interface PersonalPreferenceCommandActionParams {
  readonly t: CommandTranslateFn;
  readonly onOpenPreferences: () => void;
  readonly onSwitchLanguage: () => void;
  readonly onCustomizeSidebar?: (() => void) | undefined;
  readonly resolveShortcut?: ((id: string) => string) | undefined;
}

export function buildPersonalPreferenceCommandActions(
  params: PersonalPreferenceCommandActionParams,
): CommandPaletteAction[] {
  const {
    t,
    onOpenPreferences,
    onSwitchLanguage,
    onCustomizeSidebar,
    resolveShortcut = (id: string) => formatAppHotkeyChord(id),
  } = params;
  const settingsShortcut = resolveShortcut("open-settings");
  const items: CommandPaletteAction[] = [
    {
      id: "open-preferences",
      label: t("command.openPreferencesLabel"),
      description: t("command.openPreferencesDesc"),
      ...(settingsShortcut ? { shortcut: settingsShortcut } : {}),
      icon: <SlidersHorizontalIcon className="size-4" />,
      keywords: [
        "preferences",
        "personal",
        "appearance",
        "language",
        "defaults",
        "settings",
        ...commandKeywords(t, "cmdk.keywordTheme"),
      ],
      onSelect: onOpenPreferences,
    },
    {
      id: "switch-language",
      label: t("command.switchLanguageLabel"),
      description: t("command.switchLanguageDesc"),
      icon: <TranslateIcon className="size-4" />,
      keywords: ["language", "locale", "english", "chinese", "i18n", "translate"],
      onSelect: onSwitchLanguage,
    },
  ];
  if (onCustomizeSidebar) {
    items.push({
      id: "customize-sidebar",
      label: t("sidebarAux.customize"),
      description: t("settings.sectionBehaviorDesc"),
      icon: <PanelLeftIcon className="size-4" />,
      keywords: ["sidebar", "customize", "navigation", "badges", "hover"],
      onSelect: onCustomizeSidebar,
    });
  }
  return items;
}

export interface ContextualCommandActionParams {
  readonly t: CommandTranslateFn;
  readonly navigate: CommandNavigateFn;
  readonly todoQuickAddText: string | null;
  readonly detectedClipUrl: string | null;
  readonly isCommandMode?: boolean | undefined;
  readonly parsedLive: ParsedSuperCommandQuery;
  readonly defaultArticleSpace: Space | null;
  readonly todayDate: string;
  readonly searchIsFetching: boolean;
  readonly filteredSearchHitsCount: number;
  readonly filteredRecentDocsCount: number;
  readonly onCreateTodo: (text: string) => void;
  readonly onCreateArticle: (title: string) => void;
}

export function buildContextualCommandActions(params: ContextualCommandActionParams): CommandPaletteAction[] {
  const {
    t,
    navigate,
    todoQuickAddText,
    detectedClipUrl,
    isCommandMode = false,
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
    // Same resolver as the commit path: the preview lists exactly the fields that get persisted.
    const todoIntent = resolveCommandTodoIntent({ rawText: todoQuickAddText, todayDate });
    const fields = todoIntent.fields;
    const previewParts: string[] = [];
    if (fields.priority !== TASK_PRIORITIES.byKey.None) previewParts.push(fields.priority.toUpperCase());
    if (fields.scheduledDate) previewParts.push(fields.scheduledDate);
    if (fields.scheduledStartMin !== null) {
      previewParts.push(formatScheduledStartMin(fields.scheduledStartMin));
    }
    if (fields.durationMin) previewParts.push(`${fields.durationMin}m`);
    if (fields.dueDate) previewParts.push(fields.dueDate);
    if (fields.recurrenceRule) previewParts.push(fields.recurrenceRule);
    for (const tag of fields.tags) previewParts.push(`#${tag}`);
    const baseDesc = t("command.todoQuickAddDesc");
    items.push({
      id: `add-todo:${todoQuickAddText}`,
      label: t("command.todoQuickAddLabel", { title: todoIntent.title || todoQuickAddText }),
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
    !isCommandMode &&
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
