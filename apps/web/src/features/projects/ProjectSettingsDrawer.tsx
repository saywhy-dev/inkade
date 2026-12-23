import type {
  DocumentSummary,
  ProjectRecord,
  Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useLocalFirstProjectMutations } from "@inkade/client-runtime";
import {
  Button,
  cn,
  ConfirmActionDialog,
  Drawer,
  DrawerDescription,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  GridDisclosure,
  Input,
} from "@inkade/ui";
import { ArchiveIcon, ArchiveRestoreIcon, ChevronDownIcon, SettingsIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { DocumentPicker } from "../shell/pickers/DocumentPicker.tsx";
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
  const [advancedOpen, setAdvancedOpen] = useState(false);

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
            <DocumentPicker
              allowClear
              ariaLabel={t("projects.prdSectionTitle")}
              className="min-w-0"
              clearLabel={t("projects.prdClear")}
              disabled={readonly}
              documents={spaceArticles}
              onChange={(next) =>
                void onPatchProject({ descriptionDocId: next }).catch(() => undefined)
              }
              placeholder={t("projects.prdSelectPlaceholder")}
              size="sm"
              spaces={space ? [space] : []}
              value={project.descriptionDocId}
            />
            {project.descriptionDocId ? (
              <span className="text-[11px] text-muted-foreground" data-testid="project-unbind-main-doc-hint">
                {t("entities.projectUnbindMainDocHint")}
              </span>
            ) : null}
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
            <div className="border-t border-border/60 pt-2">
              <Button
                aria-expanded={advancedOpen}
                className="w-full justify-between"
                data-testid="project-advanced-guidance-toggle"
                onClick={() => setAdvancedOpen((prev) => !prev)}
                size="xs"
                type="button"
                variant="ghost"
              >
                <span>{t("entities.projectAdvancedSettingsToggle")}</span>
                <ChevronDownIcon className={cn("size-3.5 transition-transform", advancedOpen && "rotate-180")} />
              </Button>
              <GridDisclosure duration="quick" open={advancedOpen}>
                <div className="pt-2">
                  <ProjectGuidancePanel project={project} readonly={readonly} spaceArticles={spaceArticles} />
                </div>
              </GridDisclosure>
            </div>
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
