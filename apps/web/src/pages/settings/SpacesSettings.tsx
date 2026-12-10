import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeSpaces,
  useInkadeWorkspaceSummary,
  useLocalFirstSpaceMutations,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SettingsGroup,
  SettingsSectionHeader,
  SpaceIcon,
} from "@inkade/ui";
import {
  ArchiveRestoreIcon,
  ChevronDownIcon,
  DatabaseIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  ArchiveIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { CreateSpaceDialog } from "../../components/CreateSpaceDialog.tsx";
import { SpaceSchemaDialog } from "../../features/shell/SpaceSchemaEditor.tsx";
import { getDocumentKindLabel } from "../../features/shell/document-kind-ui-registry.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { flattenSpaceHierarchy } from "../../features/shell/space-hierarchy.ts";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";

type FlattenedSpaceRow = ReturnType<typeof flattenSpaceHierarchy>[number];

function ActiveSpacesGroup({
  rows,
  countBySpaceId,
  spaceNameById,
  onEdit,
  onOpenSchema,
  onArchive,
}: {
  readonly rows: readonly FlattenedSpaceRow[];
  readonly countBySpaceId: ReadonlyMap<string, number>;
  readonly spaceNameById: ReadonlyMap<SpaceId, string>;
  readonly onEdit: (spaceId: SpaceId) => void;
  readonly onOpenSchema: (space: Space) => void;
  readonly onArchive: (space: Space) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingsGroup title={t("settings.spacesTitle")}>
      {rows.map(({ space, depth }) => {
        const docCount = countBySpaceId.get(space.id);
        return (
          <div
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5"
            key={space.id}
            style={{ paddingLeft: `${16 + depth * 20}px` }}
          >
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <SpaceIcon color={space.color} icon={space.icon} size="sm" withChip />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-medium text-foreground">{space.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">/{space.slug}</span>
                  {typeof docCount === "number" ? (
                    <Badge size="sm" variant="secondary">
                      {t("settings.spacesCountBadge", { count: docCount })}
                    </Badge>
                  ) : null}
                  {space.defaultKind ? (
                    <Badge size="sm" variant="outline">
                      {t("settings.defaultKindBadge", {
                        kind: getDocumentKindLabel(space.defaultKind, t),
                      })}
                    </Badge>
                  ) : null}
                  {space.parentId ? (
                    <Badge size="sm" variant="outline">
                      {t("settings.parentBadge", {
                        name: spaceNameById.get(space.parentId) ?? space.parentId,
                      })}
                    </Badge>
                  ) : null}
                </div>
              </div>
            </div>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    aria-label={t("nav.spaceActions")}
                    size="icon-xs"
                    title={t("nav.spaceActions")}
                    variant="ghost"
                  />
                }
              >
                <MoreHorizontalIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={() => onEdit(space.id)}>
                  <PencilIcon />
                  <span>{t("common.edit")}</span>
                </MenuItem>
                <MenuItem onClick={() => onOpenSchema(space)}>
                  <DatabaseIcon />
                  <span>{t("settings.spaceSchemaMenu")}</span>
                </MenuItem>
                <MenuSeparator />
                <MenuItem onClick={() => onArchive(space)} variant="destructive">
                  <ArchiveIcon />
                  <span>{t("nav.archiveSpace")}</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        );
      })}
    </SettingsGroup>
  );
}

function ArchivedSpacesGroup({
  archivedSpaces,
  onUnarchive,
  unarchivePendingSpaceId,
}: {
  readonly archivedSpaces: readonly Space[];
  readonly onUnarchive: (space: Space) => void;
  readonly unarchivePendingSpaceId: SpaceId | null;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  if (archivedSpaces.length === 0) return null;
  return (
    <Collapsible onOpenChange={setOpen} open={open}>
      <SettingsGroup>
        <CollapsibleTrigger
          render={
            <button
              className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/40 sm:px-5"
              data-testid="archived-spaces-toggle"
              type="button"
            />
          }
        >
          <span className="inline-flex items-center gap-2">
            <ArchiveIcon className="size-4 text-muted-foreground" />
            <span>{t("settings.archivedSpacesTitle", { count: archivedSpaces.length })}</span>
          </span>
          <ChevronDownIcon
            className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")}
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="divide-y divide-border/70 border-t border-border/60">
          {archivedSpaces.map((space) => (
            <div
              className="flex items-center justify-between gap-3 px-4 py-2.5 opacity-75 sm:px-5"
              data-archived-space={space.id}
              key={space.id}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <SpaceIcon color={space.color} icon={space.icon} size="sm" withChip />
                <span className="truncate text-sm font-medium">{space.name}</span>
                <span className="font-mono text-xs text-muted-foreground">/{space.slug}</span>
                <Badge size="sm" variant="secondary">
                  {t("common.archived")}
                </Badge>
              </div>
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      aria-label={t("nav.spaceActions")}
                      size="icon-xs"
                      title={t("nav.spaceActions")}
                      variant="ghost"
                    />
                  }
                >
                  <MoreHorizontalIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem
                    data-pending={unarchivePendingSpaceId === space.id ? "true" : undefined}
                    onClick={() => {
                      if (unarchivePendingSpaceId === space.id) return;
                      onUnarchive(space);
                    }}
                  >
                    <ArchiveRestoreIcon />
                    <span>{t("settings.unarchiveSpace")}</span>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </div>
          ))}
        </CollapsibleContent>
      </SettingsGroup>
    </Collapsible>
  );
}

function useSpaceArchiveActions(
  archiveMutation: ReturnType<typeof useLocalFirstSpaceMutations>["archive"],
) {
  const { t } = useInkadeTranslation();
  const [pendingSpaceId, setPendingSpaceId] = useState<SpaceId | null>(null);

  /** Archive is reversible: apply instantly, then offer a 5s Undo that un-archives the Space. */
  const archiveWithUndo = (space: Space): void => {
    setPendingSpaceId(space.id);
    archiveMutation.mutate(
      { spaceId: space.id, archived: true },
      {
        onSuccess: () => {
          setPendingSpaceId(null);
          inkadeNotifier.withUndo({
            title: t("nav.spaceArchived"),
            description: space.name,
            undoLabel: t("common.undo"),
            undoErrorTitle: t("settings.unarchiveFailed"),
            onUndo: async () => {
              await archiveMutation.mutateAsync({ spaceId: space.id, archived: false });
            },
          });
        },
        onError: (err) => {
          setPendingSpaceId(null);
          inkadeNotifier.error(t("settings.archiveFailed"), err);
        },
      },
    );
  };

  const unarchive = (space: Space): void => {
    setPendingSpaceId(space.id);
    archiveMutation.mutate(
      { spaceId: space.id, archived: false },
      {
        onSuccess: () => {
          setPendingSpaceId(null);
          inkadeNotifier.success(t("settings.unarchiveSuccess"), space.name);
        },
        onError: (err) => {
          setPendingSpaceId(null);
          inkadeNotifier.error(t("settings.unarchiveFailed"), err);
        },
      },
    );
  };

  return { archiveWithUndo, unarchive, pendingSpaceId };
}

export function SpacesSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const summaryQuery = useInkadeWorkspaceSummary();
  const { archive: archiveSpaceMutation } = useLocalFirstSpaceMutations();
  const { archiveWithUndo, unarchive, pendingSpaceId } = useSpaceArchiveActions(archiveSpaceMutation);

  const [spaceDialogOpen, setSpaceDialogOpen] = useState(false);
  const [editingSpaceId, setEditingSpaceId] = useState<SpaceId | null>(null);
  const [schemaSpace, setSchemaSpace] = useState<Space | null>(null);

  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const activeRows = useMemo(() => flattenSpaceHierarchy(spaces), [spaces]);
  const archivedSpaces = useMemo(() => spaces.filter((s) => s.archivedAt !== null), [spaces]);
  const spaceNameById = useMemo(() => new Map(spaces.map((s) => [s.id, s.name])), [spaces]);
  const countBySpaceId = useMemo(
    () => new Map((summaryQuery.data?.spaces ?? []).map((item) => [item.spaceId, item.activeCount])),
    [summaryQuery.data],
  );
  const editingSpace = useMemo(
    () => spaces.find((s) => s.id === editingSpaceId) ?? null,
    [spaces, editingSpaceId],
  );

  return (
    <div className="flex flex-col gap-6" data-setting-id="archive-space">
      <SettingsSectionHeader
        actions={
          <Button
            onClick={() => {
              setEditingSpaceId(null);
              setSpaceDialogOpen(true);
            }}
            size="sm"
          >
            <PlusIcon />
            {t("settings.createSpace")}
          </Button>
        }
        description={t("settings.sectionSpacesDesc")}
        title={t("settings.sectionSpacesLabel")}
      />

      {spacesQuery.isPending ? (
        <SettingsGroupSkeleton rows={4} showGroupHeader variant="space" />
      ) : (
        <ActiveSpacesGroup
          countBySpaceId={countBySpaceId}
          onArchive={archiveWithUndo}
          onEdit={(spaceId) => {
            setEditingSpaceId(spaceId);
            setSpaceDialogOpen(true);
          }}
          onOpenSchema={setSchemaSpace}
          rows={activeRows}
          spaceNameById={spaceNameById}
        />
      )}

      <ArchivedSpacesGroup
        archivedSpaces={archivedSpaces}
        onUnarchive={unarchive}
        unarchivePendingSpaceId={pendingSpaceId}
      />

      <CreateSpaceDialog editingSpace={editingSpace} onOpenChange={setSpaceDialogOpen} open={spaceDialogOpen} spaces={spaces} />

      {schemaSpace ? (
        <SpaceSchemaDialog
          onOpenChange={(open) => {
            if (!open) setSchemaSpace(null);
          }}
          open
          spaceId={schemaSpace.id}
          spaceName={schemaSpace.name}
        />
      ) : null}
    </div>
  );
}
