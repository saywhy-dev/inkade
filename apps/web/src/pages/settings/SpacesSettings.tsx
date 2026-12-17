import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeSpaces,
  useInkadeWorkspaceSummary,
  useLocalFirstSpaceMutations,
  useSessionCapabilities,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SettingsDisclosure,
  SettingsGroup,
  SettingsSectionHeader,
  SpaceIcon,
} from "@inkade/ui";
import {
  ArchiveRestoreIcon,
  DatabaseIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  ArchiveIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { CreateSpaceDialog } from "../../components/CreateSpaceDialog.tsx";
import { SpaceSchemaDialog } from "../../features/shell/SpaceSchemaEditor.tsx";
import { getDocumentKindLabel } from "../../features/shell/document-kind-ui-registry.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { flattenSpaceHierarchy } from "../../features/shell/space-hierarchy.ts";
import { useSettingsDisclosureAutoExpand } from "./settings-search-context.tsx";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "./SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";

const ARCHIVED_SPACE_SETTING_IDS = ["archive-space", "archived-spaces"] as const;

type FlattenedSpaceRow = ReturnType<typeof flattenSpaceHierarchy>[number];

function ActiveSpacesGroup({
  rows,
  countBySpaceId,
  spaceNameById,
  canManage,
  onEdit,
  onOpenSchema,
  onArchive,
}: {
  readonly rows: readonly FlattenedSpaceRow[];
  readonly countBySpaceId: ReadonlyMap<string, number>;
  readonly spaceNameById: ReadonlyMap<SpaceId, string>;
  readonly canManage: boolean;
  readonly onEdit: (spaceId: SpaceId) => void;
  readonly onOpenSchema: (space: Space) => void;
  readonly onArchive: (space: Space) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingsGroup title={t("settings.spacesTitle")}>
      {!canManage ? <SettingsReadOnlyNotice testId="spaces-panel-readonly-hint" /> : null}
      <SettingsPanelStateShell
        emptyLabel={t("scope.noSpaces")}
        emptyTestId="spaces-panel-empty"
        isEmpty={rows.length === 0}
        isError={false}
        isPending={false}
        onRetry={() => undefined}
      >
        {rows.map(({ space, depth }) => {
        const docCount = countBySpaceId.get(space.id);
        return (
          <div
            className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5"
            key={space.id}
          >
            <div
              className="flex min-w-0 flex-1 items-center gap-3"
              style={depth > 0 ? { paddingLeft: `${depth * 20}px` } : undefined}
            >
              <SpaceIcon color={space.color} icon={space.icon} size="sm" withChip />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-medium text-foreground">{space.name}</span>
                  {space.parentId ? (
                    <Badge size="sm" variant="outline">
                      {t("settings.parentBadge", {
                        name: spaceNameById.get(space.parentId) ?? space.parentId,
                      })}
                    </Badge>
                  ) : null}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground sm:hidden">
                  <span className="font-mono">/{space.slug}</span>
                  {space.defaultKind ? (
                    <span>{getDocumentKindLabel(space.defaultKind, t)}</span>
                  ) : null}
                  {typeof docCount === "number" ? (
                    <span className="tabular-nums">
                      {t("settings.spacesCountBadge", { count: docCount })}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="hidden shrink-0 items-center gap-3 sm:flex">
              <span className="w-28 truncate font-mono text-xs text-muted-foreground">
                /{space.slug}
              </span>
              <div className="flex w-28 items-center">
                {space.defaultKind ? (
                  <Badge size="sm" variant="outline">
                    {t("settings.defaultKindBadge", {
                      kind: getDocumentKindLabel(space.defaultKind, t),
                    })}
                  </Badge>
                ) : null}
              </div>
              <div className="flex w-20 justify-end">
                {typeof docCount === "number" ? (
                  <Badge className="tabular-nums" size="sm" variant="secondary">
                    {t("settings.spacesCountBadge", { count: docCount })}
                  </Badge>
                ) : null}
              </div>
            </div>

            {canManage ? (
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
            ) : null}
          </div>
        );
        })}
      </SettingsPanelStateShell>
    </SettingsGroup>
  );
}

function ArchivedSpacesGroup({
  archivedSpaces,
  canManage,
  onUnarchive,
  unarchivePendingSpaceId,
}: {
  readonly archivedSpaces: readonly Space[];
  readonly canManage: boolean;
  readonly onUnarchive: (space: Space) => void;
  readonly unarchivePendingSpaceId: SpaceId | null;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const handleAutoExpand = useCallback(() => setOpen(true), []);

  useSettingsDisclosureAutoExpand(ARCHIVED_SPACE_SETTING_IDS, handleAutoExpand);

  if (archivedSpaces.length === 0) return null;
  return (
    <SettingsDisclosure
      badge={
        <Badge className="tabular-nums" size="sm" variant="secondary">
          {archivedSpaces.length}
        </Badge>
      }
      onOpenChange={setOpen}
      open={open}
      settingId="archive-space"
      title={t("settings.archivedSpacesTitle", { count: archivedSpaces.length })}
    >
      {archivedSpaces.map((space) => (
        <div
          className="flex items-center justify-between gap-3 px-4 py-2.5 opacity-75 sm:px-5"
          data-archived-space={space.id}
          key={space.id}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <SpaceIcon color={space.color} icon={space.icon} size="sm" withChip />
            <span className="truncate text-sm font-medium">{space.name}</span>
          </div>
          <div className="hidden shrink-0 items-center gap-3 sm:flex">
            <span className="w-28 truncate font-mono text-xs text-muted-foreground">
              /{space.slug}
            </span>
            <div className="flex w-28 items-center">
              <Badge size="sm" variant="secondary">
                {t("common.archived")}
              </Badge>
            </div>
          </div>
          {canManage ? (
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
          ) : null}
        </div>
      ))}
    </SettingsDisclosure>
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
  const capabilities = useSessionCapabilities();
  const canManageSpaces = !capabilities.isOperatorReadOnly;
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
    <div
      className="flex flex-col gap-6"
      data-setting-id={archivedSpaces.length === 0 ? "archive-space" : undefined}
    >
      <SettingsSectionHeader
        actions={
          canManageSpaces ? (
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
          ) : undefined
        }
        description={t("settings.sectionSpacesDesc")}
        title={t("settings.sectionSpacesLabel")}
      />

      {spacesQuery.isPending ? (
        <SettingsGroupSkeleton rows={4} showGroupHeader variant="space" />
      ) : spacesQuery.isError ? (
        <SettingsGroup title={t("settings.spacesTitle")}>
          <SettingsPanelStateShell
            error={spacesQuery.error}
            errorTestId="spaces-panel-error"
            isError
            isPending={false}
            onRetry={() => {
              void spacesQuery.refetch();
            }}
          >
            {null}
          </SettingsPanelStateShell>
        </SettingsGroup>
      ) : (
        <ActiveSpacesGroup
          canManage={canManageSpaces}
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
        canManage={canManageSpaces}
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
