import type { DocumentKind } from "@inkade/core";
import { ListTreeIcon } from "@inkade/ui";
import { CalendarIcon as CalendarDuotoneIcon } from "@solar-icons/react/bold-duotone/calendar";
import { ChatSquareCodeIcon as ChatSquareCodeDuotoneIcon } from "@solar-icons/react/bold-duotone/chat-square-code";
import { ChecklistMinimalisticIcon as ChecklistDuotoneIcon } from "@solar-icons/react/bold-duotone/checklist-minimalistic";
import { InboxIcon as InboxDuotoneIcon } from "@solar-icons/react/bold-duotone/inbox";
import { LibraryIcon as LibraryDuotoneIcon } from "@solar-icons/react/bold-duotone/library";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { ChatSquareCodeIcon } from "@solar-icons/react/linear/chat-square-code";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { FileAddIcon } from "@solar-icons/react/linear/file-add";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { FolderTreeIcon } from "@solar-icons/react/linear/folder-tree";
import { InboxIcon } from "@solar-icons/react/linear/inbox";
import { LibraryIcon } from "@solar-icons/react/linear/library";
import { PaperclipIcon } from "@solar-icons/react/linear/paperclip";
import { PlugCircleIcon } from "@solar-icons/react/linear/plug-circle";
import { SettingsIcon } from "@solar-icons/react/linear/settings";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { StructureIcon } from "@solar-icons/react/linear/structure";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import type { WorkspaceNavIconKey } from "../../features/shell/workspace-commands.ts";
import type { WorkspaceTabItem, WorkspaceTabRouteKind } from "../../features/shell/workspace-tabs-store.ts";

export type NavIconComponent = React.ComponentType<{ readonly className?: string | undefined }>;

const LINEAR_NAV_ICONS: Readonly<Record<WorkspaceNavIconKey, NavIconComponent>> = {
  daily: CalendarIcon,
  tasks: CheckSquareIcon,
  inbox: InboxIcon,
  library: LibraryIcon,
  threads: ChatSquareCodeIcon,
  ask: SparklesIcon,
  graph: StructureIcon,
  connect: PlugCircleIcon,
  trash: TrashBinMinimalisticIcon,
  settings: SettingsIcon,
  space: FolderTreeIcon,
  document: FileTextIcon,
};

const DUOTONE_NAV_ICONS: Readonly<Partial<Record<WorkspaceNavIconKey, NavIconComponent>>> = {
  daily: CalendarDuotoneIcon,
  tasks: ChecklistDuotoneIcon,
  inbox: InboxDuotoneIcon,
  library: LibraryDuotoneIcon,
  threads: ChatSquareCodeDuotoneIcon,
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
  const Icon =
    variant === "duotone"
      ? (DUOTONE_NAV_ICONS[iconKey] ?? LINEAR_NAV_ICONS[iconKey])
      : LINEAR_NAV_ICONS[iconKey];
  return <Icon className={className} />;
}

const TAB_ICON_BY_ROUTE_KIND: Readonly<Record<Exclude<WorkspaceTabRouteKind, "doc">, NavIconComponent>> = {
  daily: CalendarIcon,
  tasks: CheckSquareIcon,
  inbox: InboxIcon,
  threads: ChatSquareCodeIcon,
  ask: SparklesIcon,
  graph: StructureIcon,
  library: FolderTreeIcon,
  "connect-ai": PlugCircleIcon,
  settings: SettingsIcon,
  "doc-new": FileAddIcon,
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
