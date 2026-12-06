import { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { Card } from "@inkade/ui/primitives";
import { ClipperStatusBanner } from "../shared/ClipperStatusBanner.tsx";
import { TemplateDryRunTester } from "./TemplateDryRunTester.tsx";
import { TemplateEditorForm } from "./TemplateEditorForm.tsx";
import { TemplateToolbar } from "./TemplateToolbar.tsx";
import { useTemplateManagerState } from "./useTemplateManagerState.ts";

export interface TemplateManagerProps {
  readonly client: InkadeClient | null;
}

export function TemplateManager({ client }: TemplateManagerProps) {
  useInkadeTranslation();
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

      {state.selected ? (
        <div className="flex flex-col gap-3 border-t border-border/70 pt-3">
          <TemplateEditorForm
            canDelete={state.templates.length > 1}
            form={state.form}
            onDeleteSelected={() => void state.handleDeleteSelected()}
            onSubmitSave={() => void state.handleSaveSelected()}
            onToggleTester={() => state.setTesterOpen((v) => !v)}
            testerOpen={state.testerOpen}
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

      <ClipperStatusBanner status={state.notice} />
    </Card>
  );
}
