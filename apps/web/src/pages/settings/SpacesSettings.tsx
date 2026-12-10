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
  ConfirmActionDialog,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SettingsGroup,
  SettingsSectionHeader,
  SpaceIcon,
} from "@inkade/ui";
import { ArchiveIcon, MoreHorizontalIcon, PencilIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { CreateSpaceDialog } from "../../components/CreateSpaceDialog.tsx";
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
  onRequestArchive,
}: {
  readonly rows: readonly FlattenedSpaceRow[];
  readonly countBySpaceId: ReadonlyMap<string, number>;
  readonly spaceNameById: ReadonlyMap<SpaceId, string>;
  readonly onEdit: (spaceId: SpaceId) => void;
  readonly onRequestArchive: (space: Space) => void;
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
                <MenuSeparator />
                <MenuItem onClick={() => onRequestArchive(space)} variant="destructive">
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
}: {
  readonly archivedSpaces: readonly Space[];
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (archivedSpaces.length === 0) return null;
  return (
    <SettingsGroup title={t("settings.archivedSpacesTitle", { count: archivedSpaces.length })}>
      {archivedSpaces.map((space) => (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 opacity-70 sm:px-5" key={space.id}>
          <div className="flex min-w-0 items-center gap-2.5">
            <SpaceIcon color={space.color} icon={space.icon} size="sm" withChip />
            <span className="truncate text-sm font-medium">{space.name}</span>
            <span className="font-mono text-xs text-muted-foreground">/{space.slug}</span>
          </div>
          <Badge size="sm" variant="secondary">
            {t("common.archived")}
          </Badge>
        </div>
      ))}
    </SettingsGroup>
  );
}

export function SpacesSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const summaryQuery = useInkadeWorkspaceSummary();
  const { archive: archiveSpaceMutation } = useLocalFirstSpaceMutations();

  const [spaceDialogOpen, setSpaceDialogOpen] = useState(false);
  const [editingSpaceId, setEditingSpaceId] = useState<SpaceId | null>(null);
  const [confirmArchiveSpace, setConfirmArchiveSpace] = useState<Space | null>(null);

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

  const handleConfirmArchive = (): void => {
    if (!confirmArchiveSpace) return;
    const targetName = confirmArchiveSpace.name;
    archiveSpaceMutation.mutate(
      { spaceId: confirmArchiveSpace.id, archived: true },
      {
        onSuccess: (res) => {
          setConfirmArchiveSpace(null);
          inkadeNotifier.success(t("nav.spaceArchived"), res.space?.name ?? targetName);
        },
        onError: (err) => inkadeNotifier.error(t("settings.archiveFailed"), err),
      },
    );
  };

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
          onEdit={(spaceId) => {
            setEditingSpaceId(spaceId);
            setSpaceDialogOpen(true);
          }}
          onRequestArchive={setConfirmArchiveSpace}
          rows={activeRows}
          spaceNameById={spaceNameById}
        />
      )}

      <ArchivedSpacesGroup archivedSpaces={archivedSpaces} />

      <CreateSpaceDialog editingSpace={editingSpace} onOpenChange={setSpaceDialogOpen} open={spaceDialogOpen} spaces={spaces} />

      <ConfirmActionDialog
        confirmLabel={t("settings.confirmArchive")}
        description={t("settings.archiveConfirmDesc", { name: confirmArchiveSpace?.name ?? "" })}
        destructive
        onConfirm={handleConfirmArchive}
        onOpenChange={(open) => {
          if (!open) setConfirmArchiveSpace(null);
        }}
        open={Boolean(confirmArchiveSpace)}
        pending={archiveSpaceMutation.isPending}
        title={t("settings.archiveConfirmTitle")}
      />
    </div>
  );
}
