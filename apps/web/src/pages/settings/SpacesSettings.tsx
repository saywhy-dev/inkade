import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeSpaces, useInkadeWorkspaceSummary } from "@inkade/sdk/react";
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
import { AddIcon } from "@solar-icons/react/linear/add";
import { ArchiveIcon } from "@solar-icons/react/linear/archive";
import { Pen2Icon } from "@solar-icons/react/linear/pen-2";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { CreateSpaceDialog } from "../../components/CreateSpaceDialog.tsx";
import { getDocumentKindLabel } from "../../features/shell/document-kind-ui-registry.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { flattenSpaceHierarchy } from "../../features/shell/space-hierarchy.ts";
import { getInkadeClient } from "../../lib/api.ts";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";

export function SpacesSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const queryClient = useQueryClient();

  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const summaryQuery = useInkadeWorkspaceSummary();

  const [spaceDialogOpen, setSpaceDialogOpen] = useState(false);
  const [editingSpaceId, setEditingSpaceId] = useState<SpaceId | null>(null);
  const [selectedArchiveId, setSelectedArchiveId] = useState<SpaceId | null>(null);
  const [confirmArchiveSpace, setConfirmArchiveSpace] = useState<Space | null>(null);

  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const activeRows = useMemo(() => flattenSpaceHierarchy(spaces), [spaces]);
  const activeSpaces = useMemo(() => activeRows.map((row) => row.space), [activeRows]);
  const archivedSpaces = useMemo(
    () => spaces.filter((s) => s.archivedAt !== null),
    [spaces],
  );
  const spaceNameById = useMemo(
    () => new Map(spaces.map((s) => [s.id, s.name])),
    [spaces],
  );
  const countBySpaceId = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of summaryQuery.data?.spaces ?? []) {
      map.set(item.spaceId, item.activeCount);
    }
    return map;
  }, [summaryQuery.data]);

  const editingSpace = useMemo(
    () => spaces.find((s) => s.id === editingSpaceId) ?? null,
    [spaces, editingSpaceId],
  );

  const archiveOptions = useMemo(
    () => activeSpaces.map((s) => ({ value: s.id, label: s.name })),
    [activeSpaces],
  );

  const archiveSpaceMutation = useMutation({
    mutationFn: (id: SpaceId) => getInkadeClient().spaces.archive(id),
    onSuccess: (archived) => {
      setConfirmArchiveSpace(null);
      setSelectedArchiveId(null);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "spaces"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      inkadeNotifier.success(t("nav.spaceArchived"), archived.name);
    },
    onError: (err) => inkadeNotifier.error(t("settings.archiveFailed"), err),
  });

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
            <AddIcon />
            {t("settings.createSpace")}
          </Button>
        }
        description={t("settings.sectionSpacesDesc")}
        title={t("settings.sectionSpacesLabel")}
      />

      {spacesQuery.isPending ? (
        <SettingsGroupSkeleton rows={4} showGroupHeader variant="space" />
      ) : (
        <SettingsGroup title={t("settings.spacesTitle")}>
          {activeRows.map(({ space, depth }) => {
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
                      <span className="truncate text-sm font-medium text-foreground">
                        {space.name}
                      </span>
                      <span className="font-mono text-xs text-muted-foreground">
                        /{space.slug}
                      </span>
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

                <Button
                  onClick={() => {
                    setEditingSpaceId(space.id);
                    setSpaceDialogOpen(true);
                  }}
                  size="xs"
                  variant="outline"
                >
                  <Pen2Icon />
                  {t("common.edit")}
                </Button>
              </div>
            );
          })}
        </SettingsGroup>
      )}

      {archivedSpaces.length > 0 ? (
        <SettingsGroup title={t("settings.archivedSpacesTitle", { count: archivedSpaces.length })}>
          {archivedSpaces.map((space) => (
            <div
              className="flex items-center justify-between gap-3 px-4 py-2.5 opacity-70 sm:px-5"
              key={space.id}
            >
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
      ) : null}

      <DangerZone>
        <SettingRow
          description={t("settings.archiveSpaceRowDesc")}
          highlighted={highlightedSettingId === "archive-space"}
          settingId="archive-space"
          title={t("settings.archiveSpaceRowTitle")}
        >
          <div className="flex flex-wrap items-center gap-2">
            <OptionalSelect<SpaceId>
              className="w-52"
              emptyLabel={t("settings.selectSpaceToArchive")}
              onValueChange={setSelectedArchiveId}
              options={archiveOptions}
              size="sm"
              value={selectedArchiveId}
            />
            <Button
              disabled={selectedArchiveId === null}
              onClick={() => {
                const target = activeSpaces.find((s) => s.id === selectedArchiveId) ?? null;
                if (target) setConfirmArchiveSpace(target);
              }}
              size="sm"
              variant="destructive-outline"
            >
              <ArchiveIcon />
              {t("nav.archiveSpace")}
            </Button>
          </div>
        </SettingRow>
      </DangerZone>

      <CreateSpaceDialog
        editingSpace={editingSpace}
        onOpenChange={setSpaceDialogOpen}
        open={spaceDialogOpen}
        spaces={spaces}
      />

      <ConfirmActionDialog
        confirmLabel={t("settings.confirmArchive")}
        description={t("settings.archiveConfirmDesc", {
          name: confirmArchiveSpace?.name ?? "",
        })}
        destructive
        onConfirm={() => {
          if (confirmArchiveSpace) {
            archiveSpaceMutation.mutate(confirmArchiveSpace.id);
          }
        }}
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
