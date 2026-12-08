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
  DangerZone,
  OptionalSelect,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
  SpaceIcon,
} from "@inkade/ui";
import { ArchiveIcon, PencilIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { CreateSpaceDialog } from "../../components/CreateSpaceDialog.tsx";
import { getDocumentKindLabel } from "../../features/shell/document-kind-ui-registry.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { flattenSpaceHierarchy } from "../../features/shell/space-hierarchy.ts";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";

type FlattenedSpaceRow = ReturnType<typeof flattenSpaceHierarchy>[number];

interface ActiveSpacesGroupProps {
  readonly rows: readonly FlattenedSpaceRow[];
  readonly countBySpaceId: ReadonlyMap<string, number>;
  readonly spaceNameById: ReadonlyMap<SpaceId, string>;
  readonly onEdit: (spaceId: SpaceId) => void;
}

function ActiveSpacesGroup({
  rows,
  countBySpaceId,
  spaceNameById,
  onEdit,
}: ActiveSpacesGroupProps): React.ReactElement {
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
            <Button onClick={() => onEdit(space.id)} size="xs" variant="outline">
              <PencilIcon />
              {t("common.edit")}
            </Button>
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

interface ArchiveSpaceDangerZoneProps {
  readonly highlighted: boolean;
  readonly selectedArchiveId: SpaceId | null;
  readonly archiveOptions: readonly { readonly value: SpaceId; readonly label: string }[];
  readonly onSelectArchiveId: (id: SpaceId | null) => void;
  readonly onRequestArchive: () => void;
}

function ArchiveSpaceDangerZone({
  highlighted,
  selectedArchiveId,
  archiveOptions,
  onSelectArchiveId,
  onRequestArchive,
}: ArchiveSpaceDangerZoneProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <DangerZone>
      <SettingRow
        description={t("settings.archiveSpaceRowDesc")}
        highlighted={highlighted}
        settingId="archive-space"
        title={t("settings.archiveSpaceRowTitle")}
      >
        <div className="flex flex-wrap items-center gap-2">
          <OptionalSelect<SpaceId>
            className="w-52"
            emptyLabel={t("settings.selectSpaceToArchive")}
            onValueChange={onSelectArchiveId}
            options={archiveOptions}
            size="sm"
            value={selectedArchiveId}
          />
          <Button
            disabled={selectedArchiveId === null}
            onClick={onRequestArchive}
            size="sm"
            variant="destructive-outline"
          >
            <ArchiveIcon />
            {t("nav.archiveSpace")}
          </Button>
        </div>
      </SettingRow>
    </DangerZone>
  );
}

export function SpacesSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const summaryQuery = useInkadeWorkspaceSummary();
  const { archive: archiveSpaceMutation } = useLocalFirstSpaceMutations();

  const [spaceDialogOpen, setSpaceDialogOpen] = useState(false);
  const [editingSpaceId, setEditingSpaceId] = useState<SpaceId | null>(null);
  const [selectedArchiveId, setSelectedArchiveId] = useState<SpaceId | null>(null);
  const [confirmArchiveSpace, setConfirmArchiveSpace] = useState<Space | null>(null);

  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const activeRows = useMemo(() => flattenSpaceHierarchy(spaces), [spaces]);
  const activeSpaces = useMemo(() => activeRows.map((row) => row.space), [activeRows]);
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
  const archiveOptions = useMemo(
    () => activeSpaces.map((s) => ({ value: s.id, label: s.name })),
    [activeSpaces],
  );

  const handleConfirmArchive = (): void => {
    if (!confirmArchiveSpace) return;
    const targetName = confirmArchiveSpace.name;
    archiveSpaceMutation.mutate(
      { spaceId: confirmArchiveSpace.id, archived: true },
      {
        onSuccess: (res) => {
          setConfirmArchiveSpace(null);
          setSelectedArchiveId(null);
          inkadeNotifier.success(t("nav.spaceArchived"), res.space?.name ?? targetName);
        },
        onError: (err) => inkadeNotifier.error(t("settings.archiveFailed"), err),
      },
    );
  };

  return (
    <div className="flex flex-col gap-6">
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
          rows={activeRows}
          spaceNameById={spaceNameById}
        />
      )}

      <ArchivedSpacesGroup archivedSpaces={archivedSpaces} />

      <ArchiveSpaceDangerZone
        archiveOptions={archiveOptions}
        highlighted={highlightedSettingId === "archive-space"}
        onRequestArchive={() => {
          const target = activeSpaces.find((s) => s.id === selectedArchiveId) ?? null;
          if (target) setConfirmArchiveSpace(target);
        }}
        onSelectArchiveId={setSelectedArchiveId}
        selectedArchiveId={selectedArchiveId}
      />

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
