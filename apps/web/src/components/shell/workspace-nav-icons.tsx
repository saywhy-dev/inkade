import type { DocumentKind } from "@inkade/core";
import {
  CalendarIcon,
  ChatCodeIcon,
  ChecklistIcon,
  CheckSquareIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderKanbanIcon,
  FolderTreeIcon,
  InboxIcon,
  type InkadeIconComponent,
  LibraryIcon,
  ListTreeIcon,
  PaperclipIcon,
  PlugIcon,
  SettingsIcon,
  SparklesIcon,
  StructureIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import type { WorkspaceNavIconKey } from "../../features/shell/workspace-commands.ts";
import type { WorkspaceTabItem, WorkspaceTabRouteKind } from "../../features/shell/workspace-tabs-store.ts";

export type NavIconComponent = InkadeIconComponent;

const NAV_ICONS: Readonly<Record<WorkspaceNavIconKey, NavIconComponent>> = {
  daily: CalendarIcon,
  tasks: CheckSquareIcon,
  projects: FolderKanbanIcon,
  inbox: InboxIcon,
  library: LibraryIcon,
  threads: ChatCodeIcon,
  ask: SparklesIcon,
  graph: StructureIcon,
  connect: PlugIcon,
  trash: TrashIcon,
  settings: SettingsIcon,
  space: FolderTreeIcon,
  document: FileTextIcon,
};

const DUOTONE_NAV_ICONS: Readonly<Partial<Record<WorkspaceNavIconKey, NavIconComponent>>> = {
  daily: CalendarIcon,
  tasks: ChecklistIcon,
  projects: FolderKanbanIcon,
  inbox: InboxIcon,
  library: LibraryIcon,
  threads: ChatCodeIcon,
};

export interface WorkspaceNavIconProps {
  readonly iconKey: WorkspaceNavIconKey;
  readonly variant?: "linear" | "duotone" | undefined;
  readonly className?: string | undefined;
}

export function WorkspaceNavIcon({
  iconKey,
  variant = "linear",
  className = "size-4 shrink-0",
}: WorkspaceNavIconProps): React.ReactElement {
  const isDuotone = variant === "duotone";
  const Icon = isDuotone
    ? (DUOTONE_NAV_ICONS[iconKey] ?? NAV_ICONS[iconKey])
    : NAV_ICONS[iconKey];
  return <Icon className={className} duotone={isDuotone} />;
}

const TAB_ICON_BY_ROUTE_KIND: Readonly<Record<Exclude<WorkspaceTabRouteKind, "doc">, NavIconComponent>> = {
  daily: CalendarIcon,
  tasks: CheckSquareIcon,
  projects: FolderKanbanIcon,
  inbox: InboxIcon,
  threads: ChatCodeIcon,
  ask: SparklesIcon,
  graph: StructureIcon,
  library: FolderTreeIcon,
  "connect-ai": PlugIcon,
  settings: SettingsIcon,
  "doc-new": FilePlusIcon,
  other: FileTextIcon,
};

const TAB_DOC_ICON_BY_KIND: Readonly<Record<DocumentKind, NavIconComponent>> = {
  outline: ListTreeIcon,
  clip: PaperclipIcon,
  article: FileTextIcon,
};

export function renderWorkspaceTabIcon(tab: Pick<WorkspaceTabItem, "routeKind" | "kind">): React.ReactElement {
  if (tab.routeKind === "doc") {
    const DocIcon = tab.kind ? TAB_DOC_ICON_BY_KIND[tab.kind] : FileTextIcon;
    return <DocIcon className="size-3.5 shrink-0 opacity-70" />;
  }
  const RouteIcon = TAB_ICON_BY_ROUTE_KIND[tab.routeKind];
  const opacityClass = tab.routeKind === "doc-new" ? "opacity-75" : "opacity-70";
  return <RouteIcon className={`size-3.5 shrink-0 ${opacityClass}`} />;
}
