import {
  asDocumentId,
  type DocumentSummary,
  type ProjectRecord,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useLocalFirstProjectMutations } from "@inkade/sdk/react";
import {
  Button,
  ConfirmActionDialog,
  Drawer,
  DrawerDescription,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  Input,
  OptionalSelect,
} from "@inkade/ui";
import { ArchiveIcon, ArchiveRestoreIcon, SettingsIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { ProjectCustomPropertiesSection } from "./ProjectCustomPropertiesSection.tsx";
import { ProjectDiscussionSection } from "./ProjectDiscussionSection.tsx";
import { ProjectGuidancePanel } from "./ProjectGuidancePanel.tsx";

export type ProjectUpdatePatch = Parameters<
  ReturnType<typeof useLocalFirstProjectMutations>["update"]["mutateAsync"]
>[0]["patch"];

export interface ProjectSettingsDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly project: ProjectRecord;
  readonly space: Space | undefined;
  readonly spaceArticles: readonly DocumentSummary[];
  readonly readonly: boolean;
  readonly onPatchProject: (
    patch: ProjectUpdatePatch,
    options?: { readonly baseVersion?: number | undefined },
  ) => Promise<{ readonly project?: ProjectRecord | null | undefined } | void>;
  readonly onOpenSchemaDialog: () => void;
  readonly onDeleted: () => void;
}

export function ProjectSettingsDrawer({
  open,
  onOpenChange,
  project,
  space,
  spaceArticles,
  readonly,
  onPatchProject,
  onOpenSchemaDialog,
  onDeleted,
}: ProjectSettingsDrawerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const projectMutations = useLocalFirstProjectMutations();
  const [deleteOpen, setDeleteOpen] = useState(false);

  const handleDelete = async (): Promise<void> => {
    try {
      await projectMutations.remove.mutateAsync(project.id);
      inkadeNotifier.success(t("projects.deletedToast"));
      setDeleteOpen(false);
      onDeleted();
    } catch (err) {
      inkadeNotifier.error(t("projects.deleteFailed"), err);
    }
  };

  const handleToggleArchive = (): void => {
    const archiving = project.archivedAt === null;
    void onPatchProject({ archived: archiving }).then(
      (res) => {
        if (!archiving) {
          inkadeNotifier.success(t("projects.unarchivedToast"), project.name);
          return;
        }
        const returnedVersion =
          res && typeof res === "object" && "project" in res ? res.project?.version : undefined;
        const undoBaseVersion =
          returnedVersion !== undefined && returnedVersion !== project.version
            ? returnedVersion
            : undefined;
        inkadeNotifier.withUndo({
          title: t("projects.archivedToast"),
          description: project.name,
          undoLabel: t("common.undo"),
          undoErrorTitle: t("projects.updateFailed"),
          onUndo: async () => {
            await onPatchProject({ archived: false }, { baseVersion: undoBaseVersion });
          },
        });
      },
      // Failure toast is handled by onPatchProject; keep caller settled to avoid unhandled rejection.
      () => undefined,
    );
  };

  return (
    <Drawer onOpenChange={onOpenChange} open={open} side="right">
      <DrawerPopup className="min-w-0 max-sm:w-full sm:max-w-[460px]" data-testid="project-settings-drawer" side="right" showCloseButton>
        <DrawerHeader>
          <DrawerTitle className="flex items-center gap-2">
            <SettingsIcon className="size-4" />
            <span>{t("projects.settingsTitle")}</span>
          </DrawerTitle>
          <DrawerDescription>{t("projects.settingsDesc")}</DrawerDescription>
        </DrawerHeader>
        <DrawerPanel className="flex flex-col gap-4">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-foreground">{t("projects.keyPrefixLabel")}</span>
            <Input
              className="font-mono uppercase"
              data-testid="project-settings-key-prefix"
              disabled
              readOnly
              size="sm"
              value={project.keyPrefix}
            />
            <span className="text-[11px] text-muted-foreground">{t("projects.keyPrefixHint")}</span>
          </label>

          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-foreground">{t("projects.prdSectionTitle")}</span>
            <OptionalSelect
              className="min-w-0"
              disabled={readonly}
              emptyLabel={t("projects.prdClear")}
              onValueChange={(next) =>
                void onPatchProject({ descriptionDocId: next ? asDocumentId(next) : null }).catch(
                  () => undefined,
                )
              }
              options={spaceArticles
                .filter((doc) => doc.trashedAt === null)
                .map((doc) => ({ value: doc.id, label: doc.title || t("common.untitled") }))}
              placeholder={t("projects.prdSelectPlaceholder")}
              size="sm"
              value={project.descriptionDocId}
            />
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-foreground">{t("projects.customSchemaTitle")}</span>
            <Button disabled={readonly || !space} onClick={onOpenSchemaDialog} size="sm" type="button" variant="outline">
              {t("projects.customSchemaManage")}
            </Button>
          </div>

          <div className="border-t border-border/60 pt-3">
            <ProjectCustomPropertiesSection
              onOpenSchemaDialog={onOpenSchemaDialog}
              onUpdateProperties={async (next) => {
                await onPatchProject({ properties: next });
              }}
              project={project}
              readonly={readonly}
            />
          </div>

          <div className="border-t border-border/60 pt-3">
            <ProjectDiscussionSection project={project} readonly={readonly} />
          </div>

          {space ? (
            <ProjectGuidancePanel project={project} readonly={readonly} spaceArticles={spaceArticles} />
          ) : null}

          {!readonly ? (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-3">
              <Button
                onClick={handleToggleArchive}
                size="xs"
                type="button"
                variant="ghost"
              >
                {project.archivedAt ? <ArchiveRestoreIcon className="size-3.5" /> : <ArchiveIcon className="size-3.5" />}
                <span>{project.archivedAt ? t("projects.unarchiveAction") : t("projects.archiveAction")}</span>
              </Button>
              <Button
                data-testid="project-delete-btn"
                onClick={() => setDeleteOpen(true)}
                size="xs"
                type="button"
                variant="destructive"
              >
                <TrashIcon className="size-3.5" />
                <span>{t("projects.deleteAction")}</span>
              </Button>
            </div>
          ) : null}
        </DrawerPanel>
      </DrawerPopup>
      <ConfirmActionDialog
        confirmLabel={t("projects.deleteAction")}
        description={t("projects.deleteConfirmDesc", { name: project.name })}
        destructive
        onConfirm={() => void handleDelete()}
        onOpenChange={setDeleteOpen}
        open={deleteOpen}
        pending={projectMutations.remove.isPending}
        testId="project-delete-confirm"
        title={t("projects.deleteConfirmTitle")}
      />
    </Drawer>
  );
}
