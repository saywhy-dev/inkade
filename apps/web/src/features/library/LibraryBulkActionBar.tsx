import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SpaceIcon,
} from "@inkade/ui";
import {
  FolderMoveIcon,
  LayersIcon,
  PinIcon,
  PinOffIcon,
  SparklesIcon,
  TagIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";

export interface LibraryBulkActionBarProps {
  readonly activeSpaces: readonly Space[];
  readonly bulkTagDraft: string;
  readonly bulkTagPopoverOpen: boolean;
  readonly movePending: boolean;
  readonly onBulkAddTag: (tag: string) => void;
  readonly onBulkExportContextPack?: (() => void) | undefined;
  readonly onBulkSaveContextPack?: (() => void) | undefined;
  readonly savePackPending?: boolean | undefined;
  readonly onBulkMoveSpace: (spaceId: SpaceId) => void;
  readonly onBulkPin: (nextPinned: boolean) => void;
  readonly onBulkTagDraftChange: (value: string) => void;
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
    <Menu>
      <MenuTrigger render={<Button disabled={movePending} size="xs" variant="ghost" />}>
        <FolderMoveIcon className="size-3.5" />
        <span>{t("library.bulkMoveSpace")}</span>
      </MenuTrigger>
      <MenuPopup align="center" side="top">
        {activeSpaces.map((s) => (
          <MenuItem key={s.id} onClick={() => onBulkMoveSpace(s.id)}>
            <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" />
            <span>{s.name}</span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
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
  readonly bulkTagDraft: string;
  readonly bulkTagPopoverOpen: boolean;
  readonly tagPending: boolean;
  readonly onBulkAddTag: (tag: string) => void;
  readonly onBulkTagDraftChange: (value: string) => void;
  readonly onBulkTagPopoverOpenChange: (open: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Popover onOpenChange={onBulkTagPopoverOpenChange} open={bulkTagPopoverOpen}>
      <PopoverTrigger render={<Button size="xs" variant="ghost" />}>
        <TagIcon className="size-3.5" />
        <span>{t("library.bulkAddTag")}</span>
      </PopoverTrigger>
      <PopoverPopup align="center" className="w-60" side="top" viewportClassName="p-2.5">
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (bulkTagDraft.trim() && !tagPending) onBulkAddTag(bulkTagDraft);
          }}
        >
          <Input
            autoFocus
            onChange={(e) => onBulkTagDraftChange(e.target.value)}
            placeholder={t("library.bulkTagPlaceholder")}
            size="sm"
            value={bulkTagDraft}
          />
          <Button disabled={!bulkTagDraft.trim() || tagPending} size="sm" type="submit">
            {t("library.bulkApplyTag")}
          </Button>
        </form>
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

  return (
    <div className="flex flex-wrap items-center gap-1 md:flex-nowrap">
      {onBulkExportContextPack && (
        <Button
          data-testid="library-bulk-export-context-pack-btn"
          onClick={onBulkExportContextPack}
          size="xs"
          variant="outline"
        >
          <SparklesIcon className="size-3.5 text-primary" />
          <span>{t("connect.packExportSelectionLabel", { count: selectedCount })}</span>
        </Button>
      )}
      {onBulkSaveContextPack && (
        <Button
          data-testid="library-bulk-save-pack-btn"
          loading={savePackPending}
          onClick={onBulkSaveContextPack}
          size="xs"
          variant="ghost"
        >
          <LayersIcon className="size-3.5" />
          <span>{t("library.bulkSaveAsContextPack")}</span>
        </Button>
      )}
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
      <Button disabled={trashPending} onClick={onBulkTrash} size="xs" variant="ghost">
        <TrashIcon className="size-3.5 text-destructive" />
        <span className="text-destructive">{t("library.bulkTrash")}</span>
      </Button>
    </div>
  );
}
