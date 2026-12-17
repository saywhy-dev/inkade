import type {
  DocumentSummary,
  ProjectWithTaskStats,
  Space,
  SpaceId,
  TaskPriority,
  WorkspaceGraphNode,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { SpaceIcon } from "@inkade/ui";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CalendarIcon,
  CheckCircleIcon,
  ClockIcon,
  CodeFileIcon,
  Columns2Icon,
  Columns3Icon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FilePlusIcon,
  FileTextIcon,
  FlagIcon,
  FolderMoveIcon,
  GlobeIcon,
  HashtagIcon,
  Link2Icon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PrinterIcon,
  RotateCcwIcon,
  SendIcon,
  ShareIcon,
  SparklesIcon,
  TargetIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type { EntityActionSpec } from "./entity-actions.ts";

type ContextMenuTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export interface DocumentContextMenuHandlers {
  readonly doc: Pick<DocumentSummary, "id" | "title" | "spaceId" | "pinned">;
  readonly spaces: readonly Space[];
  readonly isReadOnly?: boolean | undefined;
  readonly canSplit?: boolean | undefined;
  readonly enableOpenShortcut?: boolean | undefined;
  readonly onOpen: () => void;
  readonly onOpenSplit?: (() => void) | undefined;
  readonly onMoveSpace?: ((spaceId: SpaceId) => void) | undefined;
  readonly onManageTags?: (() => void) | undefined;
  readonly onTogglePin?: (() => void) | undefined;
  readonly onDispatchAde?: (() => void) | undefined;
  readonly onCopyLink?: (() => void) | undefined;
  readonly onCopyTitle?: (() => void) | undefined;
  readonly onCopyMarkdown?: (() => void) | undefined;
  readonly onCopyPrompt?: (() => void) | undefined;
  readonly onExportMd?: (() => void) | undefined;
  readonly onExportHtml?: (() => void) | undefined;
  readonly onExportDocx?: (() => void) | undefined;
  readonly onPrintPdf?: (() => void) | undefined;
  readonly onShare?: (() => void) | undefined;
  readonly onTrash?: (() => void) | undefined;
}

function buildDocCopySubItems(
  handlers: DocumentContextMenuHandlers,
  t: ContextMenuTranslateFn,
): EntityActionSpec[] {
  const items: EntityActionSpec[] = [];
  if (handlers.onCopyLink) {
    items.push({ kind: "item", id: "copy-link", label: t("common.contextCopyLink"), icon: <Link2Icon className="size-3.5" />, onSelect: handlers.onCopyLink });
  }
  if (handlers.onCopyTitle) {
    items.push({ kind: "item", id: "copy-title", label: t("common.contextCopyTitle"), icon: <CopyIcon className="size-3.5" />, onSelect: handlers.onCopyTitle });
  }
  if (handlers.onCopyMarkdown) {
    items.push({ kind: "item", id: "copy-md", label: t("common.contextCopyMarkdown"), icon: <CodeFileIcon className="size-3.5" />, onSelect: handlers.onCopyMarkdown });
  }
  if (handlers.onCopyPrompt) {
    items.push({ kind: "item", id: "copy-prompt", label: t("common.contextCopyPrompt"), icon: <SparklesIcon className="size-3.5" />, onSelect: handlers.onCopyPrompt });
  }
  return items;
}

function buildDocExportSubItems(
  handlers: DocumentContextMenuHandlers,
  t: ContextMenuTranslateFn,
): EntityActionSpec[] {
  const items: EntityActionSpec[] = [];
  if (handlers.onExportMd) {
    items.push({ kind: "item", id: "export-md", label: t("document.exportMarkdownLabel"), icon: <DownloadIcon className="size-3.5" />, onSelect: handlers.onExportMd });
  }
  if (handlers.onExportHtml) {
    items.push({ kind: "item", id: "export-html", label: t("editor.exportHtmlAction"), icon: <CodeFileIcon className="size-3.5" />, onSelect: handlers.onExportHtml });
  }
  if (handlers.onExportDocx) {
    items.push({ kind: "item", id: "export-docx", label: t("document.exportDocxLabel"), icon: <FileTextIcon className="size-3.5" />, onSelect: handlers.onExportDocx });
  }
  if (handlers.onPrintPdf) {
    items.push({ kind: "item", id: "print-pdf", label: t("editor.exportPdfAction"), icon: <PrinterIcon className="size-3.5" />, onSelect: handlers.onPrintPdf });
  }
  return items;
}

function buildDocMutationItems(
  handlers: DocumentContextMenuHandlers,
  t: ContextMenuTranslateFn,
): EntityActionSpec[] {
  const { doc, spaces, isReadOnly = false } = handlers;
  if (isReadOnly) return [];
  const items: EntityActionSpec[] = [];
  if (handlers.onMoveSpace && spaces.length > 0) {
    items.push({
      kind: "sub",
      id: "move-space",
      label: t("common.contextMoveToSpace"),
      icon: <FolderMoveIcon className="size-3.5" />,
      items: spaces.map((space) => ({
        kind: "item",
        id: `move-${space.id}`,
        label: space.name,
        icon: <SpaceIcon color={space.color} icon={space.icon} size="xs" tone="mono" />,
        disabled: space.id === doc.spaceId,
        onSelect: () => handlers.onMoveSpace?.(space.id),
      })),
    });
  }
  if (handlers.onManageTags) {
    items.push({ kind: "item", id: "tags", label: t("common.contextTags"), icon: <HashtagIcon className="size-3.5" />, onSelect: handlers.onManageTags });
  }
  if (handlers.onTogglePin) {
    items.push({
      kind: "item",
      id: "toggle-pin",
      label: doc.pinned ? t("document.unpin") : t("document.pin"),
      icon: doc.pinned ? <PinOffIcon className="size-3.5" /> : <PinIcon className="size-3.5" />,
      onSelect: handlers.onTogglePin,
    });
  }
  if (handlers.onDispatchAde) {
    items.push({ kind: "item", id: "dispatch-ade", label: t("document.dispatchAde"), icon: <SendIcon className="size-3.5" />, onSelect: handlers.onDispatchAde });
  }
  return items;
}

export function buildDocumentContextMenuEntries(
  handlers: DocumentContextMenuHandlers,
  t: ContextMenuTranslateFn,
): EntityActionSpec[] {
  const entries: EntityActionSpec[] = [
    {
      kind: "item",
      id: "open",
      label: t("common.contextOpen"),
      icon: <ExternalLinkIcon className="size-3.5" />,
      shortcutId: handlers.enableOpenShortcut ? "library-open" : undefined,
      onSelect: handlers.onOpen,
    },
  ];
  if (handlers.canSplit && handlers.onOpenSplit) {
    entries.push({ kind: "item", id: "open-split", label: t("common.contextOpenSplit"), icon: <Columns2Icon className="size-3.5" />, onSelect: handlers.onOpenSplit });
  }

  const mutationItems = buildDocMutationItems(handlers, t);
  if (mutationItems.length > 0) {
    entries.push({ kind: "separator", id: "sep-primary" }, ...mutationItems);
  }

  const copyItems = buildDocCopySubItems(handlers, t);
  const exportItems = buildDocExportSubItems(handlers, t);
  if (copyItems.length > 0 || exportItems.length > 0 || handlers.onShare) {
    entries.push({ kind: "separator", id: "sep-share" });
    if (copyItems.length > 0) {
      entries.push({ kind: "sub", id: "copy-sub", label: t("common.contextCopy"), icon: <CopyIcon className="size-3.5" />, items: copyItems });
    }
    if (exportItems.length > 0) {
      entries.push({ kind: "sub", id: "export-sub", label: t("common.contextExport"), icon: <DownloadIcon className="size-3.5" />, items: exportItems });
    }
    if (handlers.onShare) {
      entries.push({ kind: "item", id: "share", label: t("document.shareAction"), icon: <ShareIcon className="size-3.5" />, onSelect: handlers.onShare });
    }
  }

  if (!handlers.isReadOnly && handlers.onTrash) {
    entries.push(
      { kind: "separator", id: "sep-danger" },
      { kind: "item", id: "trash", label: t("document.trashAria"), icon: <TrashIcon className="size-3.5" />, variant: "destructive", onSelect: handlers.onTrash },
    );
  }
  return entries;
}

export type TaskSchedulePresetId = "today" | "tonight" | "tomorrow" | "anytime";
export type TaskSchedulePresetIdExtended = TaskSchedulePresetId | "this_week";

export interface TaskContextMenuHandlers {
  readonly completed: boolean;
  readonly isReadOnly?: boolean | undefined;
  readonly disableShortcutHints?: boolean | undefined;
  readonly onToggleComplete?: (() => void) | undefined;
  readonly onOpenDetails: () => void;
  readonly onSchedulePreset?: ((preset: TaskSchedulePresetId) => void) | undefined;
  /** Optional widening of `onSchedulePreset` that also accepts the `this_week` preset. */
  readonly onSchedulePresetWithWeek?: ((preset: TaskSchedulePresetIdExtended) => void) | undefined;
  readonly onSetPriority?: ((priority: TaskPriority | null) => void) | undefined;
  readonly onManageTags?: (() => void) | undefined;
  readonly onCopyLink?: (() => void) | undefined;
  readonly onDispatchAde?: (() => void) | undefined;
  readonly onConvertToDoc?: (() => void) | undefined;
  readonly onDelete?: (() => void) | undefined;
}

export function buildTaskContextMenuEntries(
  handlers: TaskContextMenuHandlers,
  t: ContextMenuTranslateFn,
): EntityActionSpec[] {
  const { isReadOnly = false, disableShortcutHints = false } = handlers;
  const entries: EntityActionSpec[] = [];
  const selectSchedulePreset = (preset: TaskSchedulePresetId): void => {
    if (handlers.onSchedulePresetWithWeek) handlers.onSchedulePresetWithWeek(preset);
    else handlers.onSchedulePreset?.(preset);
  };

  if (!isReadOnly && handlers.onToggleComplete) {
    entries.push({
      kind: "item",
      id: "toggle-complete",
      label: t("common.contextToggleComplete"),
      icon: <CheckCircleIcon className="size-3.5" />,
      shortcutId: disableShortcutHints ? undefined : "tasks-toggle-complete",
      onSelect: handlers.onToggleComplete,
    });
  }
  entries.push({
    kind: "item",
    id: "open-details",
    label: t("common.contextOpenDetails"),
    icon: <ExternalLinkIcon className="size-3.5" />,
    shortcutId: disableShortcutHints ? undefined : "tasks-open-details",
    onSelect: handlers.onOpenDetails,
  });

  if (!isReadOnly && (handlers.onSchedulePreset || handlers.onSchedulePresetWithWeek || handlers.onSetPriority || handlers.onManageTags)) {
    entries.push({ kind: "separator", id: "sep-props" });
    if (handlers.onSchedulePreset || handlers.onSchedulePresetWithWeek) {
      entries.push({
        kind: "sub",
        id: "schedule-sub",
        label: t("common.contextSchedule"),
        icon: <CalendarIcon className="size-3.5" />,
        items: [
          { kind: "item", id: "sched-today", label: t("tasks.whenToday"), onSelect: () => selectSchedulePreset("today") },
          { kind: "item", id: "sched-tonight", label: t("tasks.whenTonight"), onSelect: () => selectSchedulePreset("tonight") },
          { kind: "item", id: "sched-tomorrow", label: t("tasks.whenTomorrow"), onSelect: () => selectSchedulePreset("tomorrow") },
          ...(handlers.onSchedulePresetWithWeek
            ? [{ kind: "item" as const, id: "sched-this-week", label: t("composer.whenThisWeek"), onSelect: () => handlers.onSchedulePresetWithWeek?.("this_week") }]
            : []),
          { kind: "item", id: "sched-anytime", label: t("tasks.whenAnytime"), onSelect: () => selectSchedulePreset("anytime") },
        ],
      });
    }
    if (handlers.onSetPriority) {
      entries.push({
        kind: "sub",
        id: "priority-sub",
        label: t("common.contextPriority"),
        icon: <FlagIcon className="size-3.5" />,
        items: [
          { kind: "item", id: "prio-p1", label: t("tasks.priorityP1"), onSelect: () => handlers.onSetPriority?.("p1") },
          { kind: "item", id: "prio-p2", label: t("tasks.priorityP2"), onSelect: () => handlers.onSetPriority?.("p2") },
          { kind: "item", id: "prio-p3", label: t("tasks.priorityP3"), onSelect: () => handlers.onSetPriority?.("p3") },
          { kind: "item", id: "prio-p4", label: t("tasks.priorityP4"), onSelect: () => handlers.onSetPriority?.("p4") },
          { kind: "item", id: "prio-none", label: t("common.none"), onSelect: () => handlers.onSetPriority?.("none") },
        ],
      });
    }
    if (handlers.onManageTags) {
      entries.push({ kind: "item", id: "tags", label: t("common.contextTags"), icon: <HashtagIcon className="size-3.5" />, onSelect: handlers.onManageTags });
    }
  }

  if (handlers.onCopyLink) {
    entries.push(
      { kind: "separator", id: "sep-copy" },
      { kind: "item", id: "copy-link", label: t("common.contextCopyLink"), icon: <Link2Icon className="size-3.5" />, onSelect: handlers.onCopyLink },
    );
  }

  if (!isReadOnly && (handlers.onDispatchAde || handlers.onConvertToDoc)) {
    entries.push({ kind: "separator", id: "sep-actions" });
    if (handlers.onDispatchAde) {
      entries.push({
        kind: "item",
        id: "dispatch-ade",
        label: t("document.dispatchAde"),
        icon: <SendIcon className="size-3.5" />,
        shortcutId: disableShortcutHints ? undefined : "tasks-dispatch",
        onSelect: handlers.onDispatchAde,
      });
    }
    if (handlers.onConvertToDoc) {
      entries.push({ kind: "item", id: "convert-doc", label: t("common.contextConvertToDoc"), icon: <FileTextIcon className="size-3.5" />, onSelect: handlers.onConvertToDoc });
    }
  }

  if (!isReadOnly && handlers.onDelete) {
    entries.push(
      { kind: "separator", id: "sep-danger" },
      { kind: "item", id: "delete", label: t("common.delete"), icon: <TrashIcon className="size-3.5" />, variant: "destructive", onSelect: handlers.onDelete },
    );
  }
  return entries;
}

function formatSnoozePresetTimeHint(preset: InboxSnoozePreset, now = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  if (preset === "1h") {
    const t1h = new Date(now.getTime() + 3_600_000);
    return `${pad(t1h.getHours())}:${pad(t1h.getMinutes())}`;
  }
  if (preset === "later_today") return `${pad(Math.max(now.getHours() + 3, 18))}:00`;
  const target = new Date(now);
  const delta = preset === "tomorrow" ? 1 : (8 - target.getDay()) % 7 || 7;
  target.setDate(target.getDate() + delta);
  return `${pad(target.getMonth() + 1)}-${pad(target.getDate())} 09:00`;
}

export type InboxSnoozePreset = "1h" | "later_today" | "tomorrow" | "next_week";

export interface InboxContextMenuHandlers {
  readonly isReadOnly?: boolean | undefined;
  readonly isSnoozed?: boolean | undefined;
  readonly targetSpaces?: readonly Space[] | undefined;
  readonly onToggleUnread?: (() => void) | undefined;
  readonly onSnooze?: ((preset: InboxSnoozePreset) => void) | undefined;
  readonly onCustomSnooze?: (() => void) | undefined;
  readonly onWakeUp?: (() => void) | undefined;
  readonly onMoveToSpace?: ((spaceId: SpaceId) => void) | undefined;
  readonly onConvertToArticle?: (() => void) | undefined;
  readonly onDismiss?: (() => void) | undefined;
  readonly onOpenDocument?: (() => void) | undefined;
  readonly onOpenThreads?: (() => void) | undefined;
  readonly onDispatchAde?: (() => void) | undefined;
  readonly onTrash?: (() => void) | undefined;
}

const INBOX_SNOOZE_PRESET_OPTIONS = [
  { id: "snooze-1h", preset: "1h", key: "common.contextSnooze1h" },
  { id: "snooze-today", preset: "later_today", key: "common.contextSnoozeLaterToday" },
  { id: "snooze-tomorrow", preset: "tomorrow", key: "common.contextSnoozeTomorrow" },
  { id: "snooze-next-week", preset: "next_week", key: "common.contextSnoozeNextWeek" },
] as const;

export function buildInboxContextMenuEntries(
  handlers: InboxContextMenuHandlers,
  t: ContextMenuTranslateFn,
): EntityActionSpec[] {
  const { isReadOnly = false } = handlers;
  const entries: EntityActionSpec[] = [];
  if (!isReadOnly && handlers.onToggleUnread) {
    entries.push({ kind: "item", id: "toggle-unread", label: t("nav.shortcutInboxUnread"), icon: <CheckCircleIcon className="size-3.5" />, shortcutId: "inbox-unread", onSelect: handlers.onToggleUnread });
  }
  if (!isReadOnly && handlers.isSnoozed && handlers.onWakeUp) {
    entries.push({ kind: "item", id: "wake-up", label: t("inbox.wakeUp"), icon: <ClockIcon className="size-3.5" />, onSelect: handlers.onWakeUp });
  }
  if (!isReadOnly && (handlers.onSnooze || handlers.onCustomSnooze)) {
    const snoozeItems: EntityActionSpec[] = handlers.onSnooze
      ? INBOX_SNOOZE_PRESET_OPTIONS.map((opt) => ({
          kind: "item",
          id: opt.id,
          label: t("inbox.snoozePreviewLabel", { label: t(opt.key), time: formatSnoozePresetTimeHint(opt.preset) }),
          onSelect: () => handlers.onSnooze?.(opt.preset),
        }))
      : [];
    if (handlers.onCustomSnooze) {
      if (snoozeItems.length > 0) snoozeItems.push({ kind: "separator", id: "snooze-sep" });
      snoozeItems.push({ kind: "item", id: "snooze-custom", label: t("inbox.snoozeCustomDateMenu"), icon: <CalendarIcon className="size-3.5" />, onSelect: handlers.onCustomSnooze });
    }
    entries.push({ kind: "sub", id: "snooze-sub", label: t("common.contextSnooze"), icon: <ClockIcon className="size-3.5" />, items: snoozeItems });
  }
  if (!isReadOnly && handlers.onMoveToSpace && handlers.targetSpaces?.length) {
    entries.push({
      kind: "sub",
      id: "move-space-sub",
      label: t("inbox.moveToSpace"),
      icon: <FolderMoveIcon className="size-3.5" />,
      items: handlers.targetSpaces.map((s) => ({ kind: "item" as const, id: `move-${s.id}`, label: s.name, icon: <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" />, onSelect: () => handlers.onMoveToSpace?.(s.id) })),
    });
  }
  if (!isReadOnly && handlers.onConvertToArticle) {
    entries.push({ kind: "item", id: "convert-article", label: t("inbox.convertToArticle"), icon: <FileTextIcon className="size-3.5" />, shortcutId: "inbox-convert-article", onSelect: handlers.onConvertToArticle });
  }
  if (!isReadOnly && handlers.onDismiss) {
    entries.push({ kind: "item", id: "dismiss", label: t("nav.shortcutInboxDismiss"), icon: <ArchiveIcon className="size-3.5" />, shortcutId: "inbox-dismiss", onSelect: handlers.onDismiss });
  }
  if (handlers.onOpenDocument || handlers.onOpenThreads || (!isReadOnly && handlers.onDispatchAde)) {
    entries.push({ kind: "separator", id: "sep-nav" });
    if (handlers.onOpenDocument) entries.push({ kind: "item", id: "open-doc", label: t("common.contextOpen"), icon: <ExternalLinkIcon className="size-3.5" />, onSelect: handlers.onOpenDocument });
    if (handlers.onOpenThreads) entries.push({ kind: "item", id: "open-threads", label: t("inbox.openThreadsConsole"), icon: <ExternalLinkIcon className="size-3.5" />, onSelect: handlers.onOpenThreads });
    if (!isReadOnly && handlers.onDispatchAde) entries.push({ kind: "item", id: "dispatch-ade", label: t("document.dispatchAde"), icon: <SendIcon className="size-3.5" />, shortcutId: "inbox-dispatch", onSelect: handlers.onDispatchAde });
  }
  if (!isReadOnly && handlers.onTrash) {
    entries.push(
      { kind: "separator", id: "sep-inbox-danger" },
      { kind: "item", id: "trash", label: t("inbox.trashAria"), icon: <TrashIcon className="size-3.5" />, shortcutId: "inbox-trash", variant: "destructive", onSelect: handlers.onTrash },
    );
  }
  return entries;
}

export interface SpaceContextMenuHandlers {
  readonly space: Pick<Space, "id" | "name">;
  readonly isReadOnly?: boolean | undefined;
  readonly onCreateDoc?: (() => void) | undefined;
  readonly onEditSpace?: (() => void) | undefined;
  readonly onOpenFieldSchema?: (() => void) | undefined;
  readonly onPublishGarden?: (() => void) | undefined;
  readonly onArchiveSpace?: (() => void) | undefined;
}

/** Sidebar Space node context menu — mirrors Linear space row verbs. */
export function buildSpaceContextMenuEntries(
  handlers: SpaceContextMenuHandlers,
  t: ContextMenuTranslateFn,
): EntityActionSpec[] {
  if (handlers.isReadOnly) return [];
  const entries: EntityActionSpec[] = [];
  if (handlers.onCreateDoc) entries.push({ kind: "item", id: "space-new-doc", label: t("nav.newDocHere"), icon: <FilePlusIcon className="size-3.5" />, onSelect: handlers.onCreateDoc });
  if (handlers.onEditSpace) entries.push({ kind: "item", id: "space-edit", label: t("nav.renameOrEdit"), icon: <PencilIcon className="size-3.5" />, onSelect: handlers.onEditSpace });
  if (handlers.onOpenFieldSchema) entries.push({ kind: "item", id: "space-schema", label: t("common.contextFieldSchema"), icon: <Columns3Icon className="size-3.5" />, onSelect: handlers.onOpenFieldSchema });
  if (handlers.onPublishGarden) {
    entries.push({ kind: "separator", id: "sep-space-share" });
    entries.push({ kind: "item", id: "space-publish", label: t("garden.publishAction"), icon: <GlobeIcon className="size-3.5" />, onSelect: handlers.onPublishGarden });
  }
  if (handlers.onArchiveSpace) {
    entries.push({ kind: "separator", id: "sep-space-danger" });
    entries.push({ kind: "item", id: "space-archive", label: t("nav.archiveSpace"), icon: <ArchiveIcon className="size-3.5" />, variant: "destructive", onSelect: handlers.onArchiveSpace });
  }
  return entries;
}

export interface ProjectContextMenuHandlers {
  readonly project: Pick<ProjectWithTaskStats, "id" | "name" | "archivedAt">;
  readonly isReadOnly?: boolean | undefined;
  readonly onOpen: () => void;
  readonly onToggleArchive?: (() => void) | undefined;
  readonly onDelete?: (() => void) | undefined;
}

/** Shared Project card action descriptors driving right-click `EntityContextMenu`. */
export function buildProjectContextMenuEntries(
  handlers: ProjectContextMenuHandlers,
  t: ContextMenuTranslateFn,
): EntityActionSpec[] {
  const { project, isReadOnly = false } = handlers;
  const entries: EntityActionSpec[] = [
    { kind: "item", id: "open-project", label: t("common.contextOpen"), icon: <ExternalLinkIcon className="size-3.5" />, onSelect: handlers.onOpen },
  ];
  if (!isReadOnly && handlers.onToggleArchive) {
    entries.push(
      { kind: "separator", id: "sep-project-secondary" },
      {
        kind: "item",
        id: "archive-project",
        label: project.archivedAt ? t("projects.unarchiveAction") : t("projects.archiveAction"),
        icon: project.archivedAt ? <ArchiveRestoreIcon className="size-3.5" /> : <ArchiveIcon className="size-3.5" />,
        onSelect: handlers.onToggleArchive,
      },
    );
  }
  if (!isReadOnly && handlers.onDelete) {
    entries.push(
      { kind: "separator", id: "sep-project-danger" },
      { kind: "item", id: "delete-project", label: t("projects.deleteAction"), icon: <TrashIcon className="size-3.5" />, variant: "destructive", onSelect: handlers.onDelete },
    );
  }
  return entries;
}

export interface GraphNodeContextMenuHandlers {
  readonly node: Pick<WorkspaceGraphNode, "id" | "entityType">;
  readonly onInspectNode?: (() => void) | undefined;
  readonly onOpenPrimary: () => void;
  readonly onOpenSplit?: (() => void) | undefined;
  readonly onCopyLink?: (() => void) | undefined;
}

/** Shared Graph node action descriptors driving canvas anchored menu & drawer neighbor context menus. */
export function buildGraphNodeContextMenuEntries(
  handlers: GraphNodeContextMenuHandlers,
  t: ContextMenuTranslateFn,
): EntityActionSpec[] {
  const entries: EntityActionSpec[] = [];
  if (handlers.onInspectNode) {
    entries.push({ kind: "item", id: "inspect-node", label: t("common.contextOpenDetails"), icon: <TargetIcon className="size-3.5" />, onSelect: handlers.onInspectNode });
  }
  entries.push({ kind: "item", id: "open-primary", label: t("graph.previewOpenPrimary"), icon: <ExternalLinkIcon className="size-3.5" />, onSelect: handlers.onOpenPrimary });
  if (handlers.node.entityType === "document" && handlers.onOpenSplit) {
    entries.push({ kind: "item", id: "open-split", label: t("graph.previewOpenSplit"), icon: <Columns2Icon className="size-3.5" />, onSelect: handlers.onOpenSplit });
  }
  if (handlers.onCopyLink) {
    entries.push(
      { kind: "separator", id: "sep-graph-copy" },
      { kind: "item", id: "copy-link", label: t("common.contextCopyLink"), icon: <Link2Icon className="size-3.5" />, onSelect: handlers.onCopyLink },
    );
  }
  return entries;
}

export interface TrashDocumentContextMenuHandlers {
  readonly isReadOnly?: boolean | undefined;
  readonly canHardDelete: boolean;
  readonly isRestoring: boolean;
  readonly isDeleting: boolean;
  readonly onRestore: () => void;
  readonly onRequestHardDelete: () => void;
}

/** Shared Trash row action descriptors driving right-click `EntityContextMenu`. */
export function buildTrashDocumentContextMenuEntries(
  handlers: TrashDocumentContextMenuHandlers,
  t: ContextMenuTranslateFn,
): EntityActionSpec[] {
  if (handlers.isReadOnly) return [];
  const entries: EntityActionSpec[] = [
    {
      kind: "item",
      id: "restore-doc",
      label: t("common.restore"),
      icon: <RotateCcwIcon className="size-3.5" />,
      disabled: handlers.isDeleting || handlers.isRestoring,
      onSelect: handlers.onRestore,
    },
  ];
  if (handlers.canHardDelete) {
    entries.push(
      { kind: "separator", id: "sep-trash-danger" },
      {
        kind: "item",
        id: "hard-delete-doc",
        label: t("trash.hardDelete"),
        icon: <TrashIcon className="size-3.5" />,
        variant: "destructive",
        disabled: handlers.isDeleting || handlers.isRestoring,
        onSelect: handlers.onRequestHardDelete,
      },
    );
  }
  return entries;
}
