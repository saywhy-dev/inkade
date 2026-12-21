import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { InlineCallout } from "@inkade/ui/composites";
import { Button } from "@inkade/ui/primitives";
import { useMemo } from "react";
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
        onCancelSwitch={() => state.setPendingSwitchId(null)}
        onConfirmSaveAndSwitch={state.handleConfirmSaveAndSwitch}
        onCreateTemplate={() => void state.handleCreateTemplate()}
        onDiscardAndSwitch={() => {
          if (state.pendingSwitchId) state.setSelectedId(state.pendingSwitchId);
          state.setPendingSwitchId(null);
        }}
        onExportJson={state.handleExportJson}
        onImportJson={(e) => void state.handleImportJson(e)}
        onPullCloud={() => void state.runCloudSync("pull")}
        onPushCloud={() => void state.runCloudSync("push")}
        onResetBuiltins={() => void state.handleResetBuiltins()}
        pendingSwitchId={state.pendingSwitchId}
        syncing={state.syncing}
      />

      {state.pendingImport ? (
        <InlineCallout
          actions={
            <div className="flex flex-wrap items-center gap-1.5">
              <Button onClick={() => void state.confirmImport("merge")} size="xs" type="button">
                {t("clipper.templateImportMergeBtn")}
              </Button>
              <Button
                onClick={() => void state.confirmImport("replace")}
                size="xs"
                type="button"
                variant="outline"
              >
                {t("clipper.templateImportReplaceBtn")}
              </Button>
              <Button onClick={state.cancelImport} size="xs" type="button" variant="ghost">
                {t("common.cancel")}
              </Button>
            </div>
          }
          title={t("clipper.templateImportConfirmTitle")}
          tone="info"
        >
          {t("clipper.templateImportConfirmDesc", { count: state.pendingImport.length })}
        </InlineCallout>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-[240px_minmax(0,1fr)] lg:grid-cols-[276px_minmax(0,1fr)]">
        <TemplateDirectory
          isDirty={state.isDirty}
          onCreateFromBlueprint={(bp) => void state.handleCreateFromBlueprint(bp)}
          onSelectTemplate={state.handleSelectTemplateTab}
          selectedId={state.selected?.id}
          templates={state.templates}
        />

        {state.selected ? (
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
            testerSlot={
              <TemplateDryRunTester
                onChangeTestUrl={state.setTestUrl}
                onLoadActiveTab={() => void state.handleLoadActiveTabIntoTester()}
                open={state.testerOpen}
                preview={state.dryRunPreview}
                sampleChips={sampleChips}
                selectedTemplateId={state.selected.id}
                testUrl={state.testUrl}
              />
            }
            testUrl={state.testUrl}
          />
        ) : null}
      </div>
    </div>
  );
}
