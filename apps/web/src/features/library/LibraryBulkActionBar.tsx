import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  TagChipsInput,
} from "@inkade/ui";
import {
  FolderMoveIcon,
  LayersIcon,
  MoreHorizontalIcon,
  PinIcon,
  PinOffIcon,
  SparklesIcon,
  TagIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { SpacePicker } from "../shell/pickers/SpacePicker.tsx";

export interface LibraryBulkActionBarProps {
  readonly activeSpaces: readonly Space[];
  readonly bulkTagDraft: readonly string[];
  readonly bulkTagPopoverOpen: boolean;
  readonly movePending: boolean;
  readonly onBulkAddTag: (tags: readonly string[]) => void;
  readonly onBulkExportContextPack?: (() => void) | undefined;
  readonly onBulkSaveContextPack?: (() => void) | undefined;
  readonly savePackPending?: boolean | undefined;
  readonly onBulkMoveSpace: (spaceId: SpaceId) => void;
  readonly onBulkPin: (nextPinned: boolean) => void;
  readonly onBulkTagDraftChange: (value: readonly string[]) => void;
  readonly onBulkTagPopoverOpenChange: (open: boolean) => void;
  readonly onBulkTrash: () => void;
  readonly pinPending: boolean;
  readonly selectedCount: number;
  readonly shouldPin: boolean;
  readonly tagPending: boolean;
  readonly trashPending: boolean;
}

function BulkMoveSpaceMenu({
  activeSpaces,
  movePending,
  onBulkMoveSpace,
}: {
  readonly activeSpaces: readonly Space[];
  readonly movePending: boolean;
  readonly onBulkMoveSpace: (spaceId: SpaceId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SpacePicker
      align="center"
      disabled={movePending}
      onChange={onBulkMoveSpace}
      side="top"
      spaces={activeSpaces}
      trigger={
        <Button disabled={movePending} size="xs" type="button" variant="ghost">
          <FolderMoveIcon className="size-3.5" />
          <span>{t("library.bulkMoveSpace")}</span>
        </Button>
      }
      value={null}
    />
  );
}

function BulkAddTagPopover({
  bulkTagDraft,
  bulkTagPopoverOpen,
  tagPending,
  onBulkAddTag,
  onBulkTagDraftChange,
  onBulkTagPopoverOpenChange,
}: {
  readonly bulkTagDraft: readonly string[];
  readonly bulkTagPopoverOpen: boolean;
  readonly tagPending: boolean;
  readonly onBulkAddTag: (tags: readonly string[]) => void;
  readonly onBulkTagDraftChange: (value: readonly string[]) => void;
  readonly onBulkTagPopoverOpenChange: (open: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Popover onOpenChange={onBulkTagPopoverOpenChange} open={bulkTagPopoverOpen}>
      <PopoverTrigger render={<Button size="xs" variant="ghost" />}>
        <TagIcon className="size-3.5" />
        <span>{t("library.bulkAddTag")}</span>
      </PopoverTrigger>
      <PopoverPopup align="center" className="w-60 p-2.5" density="flush" side="top">
        <div className="flex flex-col gap-2">
          <TagChipsInput
            onChange={onBulkTagDraftChange}
            placeholder={t("library.bulkTagPlaceholder")}
            tags={bulkTagDraft}
          />
          <Button
            disabled={bulkTagDraft.length === 0 || tagPending}
            onClick={() => onBulkAddTag(bulkTagDraft)}
            size="sm"
            type="button"
          >
            {t("library.bulkApplyTag")}
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function LibraryBulkActionBar({
  activeSpaces,
  bulkTagDraft,
  bulkTagPopoverOpen,
  movePending,
  onBulkAddTag,
  onBulkExportContextPack,
  onBulkSaveContextPack,
  savePackPending = false,
  onBulkMoveSpace,
  onBulkPin,
  onBulkTagDraftChange,
  onBulkTagPopoverOpenChange,
  onBulkTrash,
  pinPending,
  selectedCount,
  shouldPin,
  tagPending,
  trashPending,
}: LibraryBulkActionBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (selectedCount === 0) return null;

  const hasMoreActions = Boolean(onBulkExportContextPack || onBulkSaveContextPack);

  return (
    <div className="flex flex-wrap items-center gap-1 md:flex-nowrap">
      <BulkMoveSpaceMenu
        activeSpaces={activeSpaces}
        movePending={movePending}
        onBulkMoveSpace={onBulkMoveSpace}
      />
      <BulkAddTagPopover
        bulkTagDraft={bulkTagDraft}
        bulkTagPopoverOpen={bulkTagPopoverOpen}
        onBulkAddTag={onBulkAddTag}
        onBulkTagDraftChange={onBulkTagDraftChange}
        onBulkTagPopoverOpenChange={onBulkTagPopoverOpenChange}
        tagPending={tagPending}
      />
      <Button disabled={pinPending} onClick={() => onBulkPin(shouldPin)} size="xs" variant="ghost">
        {shouldPin ? <PinIcon className="size-3.5" /> : <PinOffIcon className="size-3.5" />}
        <span>{shouldPin ? t("library.bulkPin") : t("library.bulkUnpin")}</span>
      </Button>
      {hasMoreActions ? (
        <Menu>
          <MenuTrigger
            render={
              <Button data-testid="library-bulk-more-btn" size="xs" type="button" variant="ghost">
                <MoreHorizontalIcon className="size-3.5" />
                <span>{t("library.bulkMoreActions")}</span>
              </Button>
            }
          />
          <MenuPopup align="end" side="top">
            {onBulkExportContextPack ? (
              <MenuItem
                data-testid="library-bulk-export-context-pack-btn"
                onClick={onBulkExportContextPack}
              >
                <SparklesIcon className="size-3.5 text-primary" />
                <span>{t("connect.packExportSelectionLabel", { count: selectedCount })}</span>
              </MenuItem>
            ) : null}
            {onBulkSaveContextPack ? (
              <MenuItem
                data-testid="library-bulk-save-pack-btn"
                disabled={savePackPending}
                onClick={onBulkSaveContextPack}
              >
                <LayersIcon className="size-3.5" />
                <span>{t("library.bulkSaveAsContextPack")}</span>
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      ) : null}
      <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border/80" />
      <Button
        className="text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
        data-testid="library-bulk-trash-btn"
        disabled={trashPending}
        onClick={onBulkTrash}
        size="xs"
        variant="ghost"
      >
        <TrashIcon className="size-3.5" />
        <span>{t("library.bulkTrash")}</span>
      </Button>
    </div>
  );
}
