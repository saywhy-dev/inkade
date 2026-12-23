import type { ProjectRecord, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { ConfirmActionSheet, MobileBottomSheet } from "../../components/native/index.ts";
import { ProjectFormSheetFields } from "./ProjectFormSheetFields.tsx";
import { ProjectFormSheetFooter } from "./ProjectFormSheetFooter.tsx";
import { useProjectFormSheetController } from "./useProjectFormSheetController.ts";

export interface ProjectFormSheetProps {
  readonly visible: boolean;
  readonly mode: "create" | "edit";
  readonly project?: ProjectRecord | undefined;
  readonly spaces: readonly Space[];
  readonly defaultSpaceId?: SpaceId | undefined;
  readonly onClose: () => void;
  readonly onCreated?: ((project: ProjectRecord) => void) | undefined;
  readonly onUpdated?: ((project: ProjectRecord) => void) | undefined;
  readonly onDeleted?: (() => void) | undefined;
}

export function ProjectFormSheet({
  visible,
  mode,
  project,
  spaces,
  defaultSpaceId,
  onClose,
  onCreated,
  onUpdated,
  onDeleted,
}: ProjectFormSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const ctrl = useProjectFormSheetController({
    visible,
    mode,
    project,
    spaces,
    defaultSpaceId,
    onClose,
    onCreated,
    onUpdated,
    onDeleted,
  });

  return (
    <>
      <MobileBottomSheet
        visible={ctrl.activeSheet === "form"}
        onClose={onClose}
        detent="tall"
        title={mode === "edit" ? t("mobile.projects.editTitle") : t("mobile.projects.createTitle")}
        testID="project-form-sheet"
        footer={
          <ProjectFormSheetFooter
            mode={mode}
            project={project}
            busy={ctrl.busy}
            canWrite={ctrl.canWrite}
            allowHardDelete={ctrl.allowHardDelete}
            onPressSubmit={ctrl.handlePressSubmit}
            onPressArchiveOrUnarchive={() => {
              if (project?.archivedAt === null) {
                ctrl.setArchiveError(null);
                ctrl.setArchiveConfirmOpen(true);
                return;
              }
              void ctrl.executeArchiveToggle(false);
            }}
            onPressDelete={() => {
              ctrl.setDeleteError(null);
              ctrl.setDeleteConfirmOpen(true);
            }}
          />
        }
      >
        <ProjectFormSheetFields
          mode={mode}
          spaces={spaces}
          name={ctrl.name}
          keyPrefix={ctrl.keyPrefix}
          keyTouched={ctrl.keyTouched}
          spaceId={ctrl.spaceId}
          status={ctrl.status}
          color={ctrl.color}
          targetDate={ctrl.targetDate}
          summary={ctrl.summary}
          errorText={ctrl.errorText}
          targetDateError={ctrl.targetDateError}
          onChangeName={ctrl.setName}
          onChangeKeyPrefix={ctrl.setKeyPrefix}
          onMarkKeyTouched={() => ctrl.setKeyTouched(true)}
          onClearError={() => ctrl.setErrorText(null)}
          onSelectSpace={ctrl.setSpaceId}
          onSelectStatus={ctrl.setStatus}
          onSelectColor={ctrl.setColor}
          onChangeTargetDate={ctrl.setTargetDate}
          onClearTargetDateError={() => ctrl.setTargetDateError(null)}
          onChangeSummary={ctrl.setSummary}
        />
      </MobileBottomSheet>

      {project ? (
        <ConfirmActionSheet
          visible={ctrl.activeSheet === "archiveConfirm"}
          testID="project-archive-confirm-sheet"
          confirmTestID="project-archive-confirm-btn"
          cancelTestID="project-archive-cancel-btn"
          tone="warning"
          title={t("mobile.projects.archiveConfirmTitle")}
          description={t("mobile.projects.archiveConfirmDesc", { name: project.name })}
          confirmLabel={t("projects.archiveAction")}
          loading={ctrl.archivePending}
          errorMessage={ctrl.archiveError}
          onConfirm={() => ctrl.executeArchiveToggle(true)}
          onClose={() => {
            if (!ctrl.archivePending) {
              ctrl.setArchiveError(null);
              ctrl.setArchiveConfirmOpen(false);
            }
          }}
        />
      ) : null}

      {project ? (
        <ConfirmActionSheet
          visible={ctrl.activeSheet === "deleteConfirm"}
          testID="project-delete-confirm-sheet"
          confirmTestID="project-delete-confirm-btn"
          cancelTestID="project-delete-cancel-btn"
          tone="destructive"
          title={t("projects.deleteConfirmTitle")}
          description={t("projects.deleteConfirmDesc", { name: project.name })}
          confirmLabel={t("projects.deleteAction")}
          loading={ctrl.deletePending}
          errorMessage={ctrl.deleteError}
          onConfirm={ctrl.handleConfirmDelete}
          onClose={() => {
            if (!ctrl.deletePending) {
              ctrl.setDeleteError(null);
              ctrl.setDeleteConfirmOpen(false);
            }
          }}
        />
      ) : null}
    </>
  );
}
