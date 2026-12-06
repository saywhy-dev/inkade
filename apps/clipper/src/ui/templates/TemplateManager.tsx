import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { InlineCallout } from "@inkade/ui/composites";
import { Button, Card } from "@inkade/ui/primitives";
import { TemplateDryRunTester } from "./TemplateDryRunTester.tsx";
import { TemplateEditorForm } from "./TemplateEditorForm.tsx";
import { TemplateToolbar } from "./TemplateToolbar.tsx";
import { useTemplateManagerState } from "./useTemplateManagerState.ts";

export interface TemplateManagerProps {
  readonly client: InkadeClient | null;
  readonly spaces?: readonly Space[] | undefined;
}

export function TemplateManager({ client, spaces = [] }: TemplateManagerProps) {
  const { t } = useInkadeTranslation();
  const state = useTemplateManagerState(client);

  return (
    <Card className="gap-3 rounded-lg px-4 py-4">
      <TemplateToolbar
        hasClient={Boolean(client)}
        isDirty={state.isDirty}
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
        onSelectTemplate={state.handleSelectTemplateTab}
        pendingSwitchId={state.pendingSwitchId}
        selectedId={state.selected?.id}
        syncing={state.syncing}
        templates={state.templates}
      />

      {state.pendingImport ? (
        <InlineCallout
          actions={
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                onClick={() => void state.confirmImport("merge")}
                size="xs"
                type="button"
              >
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
              <Button
                onClick={state.cancelImport}
                size="xs"
                type="button"
                variant="ghost"
              >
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

      {state.selected ? (
        <div className="flex flex-col gap-3 border-t border-border/70 pt-3">
          <TemplateEditorForm
            canDelete={state.templates.length > 1}
            form={state.form}
            onDeleteSelected={() => void state.handleDeleteSelected()}
            onSubmitSave={() => void state.handleSaveSelected()}
            onToggleTester={() => state.setTesterOpen((v) => !v)}
            sampleValues={state.sampleValues}
            schemaTypes={state.sampleSchemaTypes}
            spaces={spaces}
            testerOpen={state.testerOpen}
            testUrl={state.testUrl}
          />
          <TemplateDryRunTester
            onChangeTestUrl={state.setTestUrl}
            onLoadActiveTab={() => void state.handleLoadActiveTabIntoTester()}
            open={state.testerOpen}
            preview={state.dryRunPreview}
            selectedTemplateId={state.selected.id}
            testUrl={state.testUrl}
          />
        </div>
      ) : null}
    </Card>
  );
}
