import type { Space } from "@inkade/core";
import { SpaceIcon } from "@inkade/ui";
import {
  CopyIcon,
  DownloadIcon,
  FolderMoveIcon,
  LinkIcon,
  PinIcon,
  ShareIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type { CommandPaletteAction } from "./CommandPalette.tsx";
import { commandKeywords } from "./command-keywords.ts";
import type { CommandTranslateFn } from "./command-translate-types.ts";

export interface DocumentCommandActionHandlers {
  readonly title: string;
  readonly pinned: boolean;
  readonly currentSpaceId?: Space["id"] | undefined;
  readonly spaces: readonly Space[];
  readonly groupLabel: string;
  readonly onMoveToSpace: (spaceId: Space["id"]) => void;
  readonly onTogglePin: () => void;
  readonly onCopyLink: () => void;
  readonly onCopyMarkdown: () => void;
  readonly onShare: () => void;
  readonly onExportMarkdown: () => void;
  readonly onTrash: () => void;
}

/**
 * Page-scoped verbs for `/docs/$docId` — pinned as the first `Cmd+K` group exactly like Linear's
 * context-aware command menu, so document mutations never require leaving the keyboard.
 */
export function buildDocumentCommandActions(
  t: CommandTranslateFn,
  handlers: DocumentCommandActionHandlers,
): CommandPaletteAction[] {
  const group = handlers.groupLabel;
  return [
    {
      id: "doc-move-space",
      label: t("cmdk.moveDocToSpace"),
      description: t("cmdk.moveDocToSpaceDesc"),
      icon: <FolderMoveIcon className="size-4" />,
      keywords: ["move", "space", "folder", ...commandKeywords(t, "cmdk.keywordMoveSpace")],
      group,
      onSelect: () => undefined,
      submenu: handlers.spaces.map((space) => ({
        id: `move-doc-to-${space.id}`,
        label: space.name,
        icon: <SpaceIcon color={space.color} icon={space.icon} size="sm" />,
        active: space.id === handlers.currentSpaceId,
        onSelect: () => handlers.onMoveToSpace(space.id),
      })),
    },
    {
      id: "doc-toggle-pin",
      label: handlers.pinned ? t("document.unpin") : t("document.pin"),
      description: handlers.title,
      icon: <PinIcon className="size-4" />,
      keywords: ["pin", "unpin", ...commandKeywords(t, "cmdk.keywordPin")],
      group,
      onSelect: handlers.onTogglePin,
    },
    {
      id: "doc-copy-link",
      label: t("common.contextCopyLink"),
      icon: <LinkIcon className="size-4" />,
      keywords: ["copy", "link", "url", ...commandKeywords(t, "cmdk.keywordLink")],
      group,
      onSelect: handlers.onCopyLink,
    },
    {
      id: "doc-copy-markdown",
      label: t("common.contextCopyMarkdown"),
      description: handlers.title,
      icon: <CopyIcon className="size-4" />,
      keywords: ["copy", "markdown", "md", ...commandKeywords(t, "cmdk.keywordCopy")],
      group,
      onSelect: handlers.onCopyMarkdown,
    },
    {
      id: "doc-share",
      label: t("document.shareAction"),
      icon: <ShareIcon className="size-4" />,
      keywords: ["share", "public", "link", ...commandKeywords(t, "cmdk.keywordShare")],
      group,
      onSelect: handlers.onShare,
    },
    {
      id: "doc-export-markdown",
      label: t("document.exportMarkdownLabel"),
      icon: <DownloadIcon className="size-4" />,
      keywords: ["export", "download", "markdown", ...commandKeywords(t, "cmdk.keywordExport")],
      group,
      onSelect: handlers.onExportMarkdown,
    },
    {
      id: "doc-trash",
      label: t("document.trashAria"),
      icon: <TrashIcon className="size-4 text-destructive-text" />,
      keywords: ["trash", "delete", "remove", ...commandKeywords(t, "cmdk.keywordTrash")],
      group,
      onSelect: handlers.onTrash,
    },
  ];
}
