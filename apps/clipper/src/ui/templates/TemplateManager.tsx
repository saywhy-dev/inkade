import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { cn } from "@inkade/ui/primitives";
import { useMemo } from "react";
import { TemplateDiffDialog } from "./TemplateDiffDialog.tsx";
import { TemplateDirectory } from "./TemplateDirectory.tsx";
import { TemplateDryRunTester } from "./TemplateDryRunTester.tsx";
import { TemplateEditorForm } from "./TemplateEditorForm.tsx";
import { TemplateToolbar } from "./TemplateToolbar.tsx";
import { getSampleUrlsForTemplate } from "./template-blueprints.ts";
import { useTemplateManagerState } from "./useTemplateManagerState.ts";

export interface TemplateManagerProps {
  readonly client: InkadeClient | null;
  readonly spaces?: readonly Space[] | undefined;
  readonly initialTemplateId?: string | null | undefined;
  readonly onConsumeInitialTemplateId?: (() => void) | undefined;
}

export function TemplateManager({
  client,
  spaces = [],
  initialTemplateId,
  onConsumeInitialTemplateId,
}: TemplateManagerProps) {
  const { t } = useInkadeTranslation();
  const state = useTemplateManagerState({
    client,
    initialTemplateId,
    onConsumeInitialTemplateId,
  });

  const sampleChips = useMemo(
    () => getSampleUrlsForTemplate(state.selected?.triggers ?? []),
    [state.selected?.triggers],
  );

  return (
    <div className="flex flex-col gap-5" data-testid="template-studio">
      <TemplateToolbar
        hasClient={Boolean(client)}
        onCancelSwitch={state.handleCancelPendingAction}
        onConfirmSaveAndSwitch={state.handleConfirmSaveAndSwitch}
        onCreateTemplate={() => void state.handleCreateTemplate()}
        onDiscardAndSwitch={state.handleDiscardAndSwitch}
        onExportJson={state.handleExportJson}
        onImportJson={(e) => void state.handleImportJson(e)}
        onPullCloud={() => void state.runCloudSync("pull")}
        onPushCloud={() => void state.runCloudSync("push")}
        onResetBuiltins={state.handleRequestResetBuiltins}
        pendingSwitchId={state.pendingSwitchId}
        syncing={state.syncing}
      />

      <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-[240px_minmax(0,1fr)] lg:grid-cols-[256px_minmax(0,1fr)]">
        <TemplateDirectory
          isDirty={state.isDirty}
          onCreateFromBlueprint={(bp) => void state.handleCreateFromBlueprint(bp)}
          onSelectTemplate={state.handleSelectTemplateTab}
          selectedId={state.selected?.id}
          templates={state.templates}
        />

        {state.selected ? (
          <div
            className={cn(
              "grid grid-cols-1 items-start gap-4",
              state.testerOpen && "xl:grid-cols-[minmax(0,1fr)_minmax(340px,420px)]",
            )}
            data-testid="template-split-workspace"
          >
            <TemplateEditorForm
              canDelete={state.templates.length > 1}
              form={state.form}
              isDirty={state.isDirty}
              key={state.selected.id}
              onDeleteSelected={() => void state.handleDeleteSelected()}
              onSubmitSave={() => void state.handleSaveSelected()}
              onToggleTester={() => state.setTesterOpen((v) => !v)}
              sampleValues={state.sampleValues}
              schemaTypes={state.sampleSchemaTypes}
              spaces={spaces}
              templateId={state.selected.id}
              testerOpen={state.testerOpen}
              testUrl={state.testUrl}
            />

            {state.testerOpen ? (
              <aside
                aria-label={t("clipper.templatePreviewPaneTitle")}
                className="xl:sticky xl:top-4"
                data-testid="template-preview-pane"
              >
                <TemplateDryRunTester
                  onChangeTestUrl={state.setTestUrl}
                  onLoadActiveTab={() => void state.handleLoadActiveTabIntoTester()}
                  open={state.testerOpen}
                  preview={state.dryRunPreview}
                  sampleChips={sampleChips}
                  selectedTemplateId={state.selected.id}
                  testUrl={state.testUrl}
                />
              </aside>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Diff preview dialog for Import (merge / replace) */}
      <TemplateDiffDialog
        confirmLabel={t("clipper.templateDiffConfirmImportBtn")}
        description={t("clipper.templateImportConfirmDesc", {
          count: state.pendingImport?.length ?? 0,
        })}
        diff={state.pendingImportDiff}
        importStrategy={state.importStrategy}
        onCancel={state.cancelImport}
        onConfirm={() => void state.confirmImport(state.importStrategy)}
        onImportStrategyChange={state.setImportStrategy}
        open={state.pendingImport !== null}
        title={t("clipper.templateImportConfirmTitle")}
      />

      {/* Diff preview dialog for Reset Built-in Templates */}
      <TemplateDiffDialog
        confirmLabel={t("clipper.templateDiffConfirmResetBtn")}
        description={t("clipper.templateDiffResetDesc", {
          count: BUILTIN_CLIPPER_TEMPLATES.length,
        })}
        destructive
        diff={state.resetDiff}
        onCancel={() => state.setResetPreviewOpen(false)}
        onConfirm={() => void state.handleResetBuiltins()}
        open={state.resetPreviewOpen}
        title={t("clipper.templateDiffResetTitle")}
      />

      {/* Diff preview dialog for Cloud Push / Pull */}
      <TemplateDiffDialog
        busy={state.syncing}
        confirmLabel={
          state.pendingCloudSync?.action === "push"
            ? t("clipper.templateDiffConfirmPushBtn")
            : t("clipper.templateDiffConfirmPullBtn")
        }
        description={
          state.pendingCloudSync?.action === "push"
            ? t("clipper.templateDiffPushDesc")
            : t("clipper.templateDiffPullDesc")
        }
        diff={state.pendingCloudSync?.diff ?? null}
        onCancel={state.cancelCloudSync}
        onConfirm={() => void state.confirmCloudSync()}
        open={state.pendingCloudSync !== null}
        title={
          state.pendingCloudSync?.action === "push"
            ? t("clipper.templateDiffPushTitle")
            : t("clipper.templateDiffPullTitle")
        }
      />
    </div>
  );
}
