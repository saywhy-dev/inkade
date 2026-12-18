import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Form,
  SettingsDisclosure,
  SettingsSectionHeader,
} from "@inkade/ui";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { useUnsavedChangesBlocker } from "../../features/shell/navigation.ts";
import { AiGatewaySection } from "./AiGatewaySection.tsx";
import { EmbeddingConfigSection } from "./EmbeddingConfigSection.tsx";
import { RagDiagnosticsRows, RagIndexHealthGroup } from "./RagIndexStatusSection.tsx";
import { useSettingsDisclosureAutoExpand } from "./settings-search-context.tsx";
import { useIntelligenceSettings } from "./useIntelligenceSettings.ts";

const RAG_DIAGNOSTIC_SETTING_IDS = [
  "rag-tech-diagnostics",
  "rag-engine",
  "rag-doc-count",
] as const;

export function IntelligenceSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const s = useIntelligenceSettings();
  const [diagOpen, setDiagOpen] = useState(false);
  const handleDiagAutoExpand = useCallback(() => setDiagOpen(true), []);

  useSettingsDisclosureAutoExpand(RAG_DIAGNOSTIC_SETTING_IDS, handleDiagAutoExpand);

  const blockerOptions = useMemo(
    () => ({
      owner: "settings" as const,
      onDiscardAndLeave: () => s.aiForm.reset(),
      onSaveAndLeave: s.saveAiDraftForLeave,
    }),
    [s.aiForm, s.saveAiDraftForLeave],
  );
  useUnsavedChangesBlocker(
    s.aiForm.formState.isDirty,
    t("settings.aiUnsavedConfirmMessage"),
    blockerOptions,
  );

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        actions={
          <Badge size="sm" variant="info">
            {t("settings.builtinCapabilityBadge")}
          </Badge>
        }
        description={t("settings.sectionRagDesc")}
        title={t("settings.sectionRagLabel")}
      />

      <Form {...s.aiForm}>
        <form className="flex flex-col gap-6" noValidate onSubmit={(e) => void s.onAiSubmit(e)}>
          <AiGatewaySection
            aiClearKey={s.aiClearKey}
            aiEnabled={s.aiEnabled}
            aiProvider={s.aiProvider}
            aiSettings={s.aiSettings}
            canReindex={s.canReindex}
            form={s.aiForm}
            isLlmConfigured={s.isLlmConfigured}
            onProviderChange={s.onProviderChange}
            onToggleAiEnabled={s.onToggleAiEnabled}
            permissionLabel={s.permissionLabel}
            saveAiPending={s.saveAiPending}
          />
          <EmbeddingConfigSection
            aiSettings={s.aiSettings}
            canReindex={s.canReindex}
            embClearKey={s.embClearKey}
            embProvider={s.embProvider}
            form={s.aiForm}
            lastEmbTest={s.lastEmbTest}
            onEmbeddingProviderChange={s.onEmbeddingProviderChange}
            onTestEmbedding={s.onTestEmbedding}
            saveAiPending={s.saveAiPending}
            testEmbPending={s.testEmbPending}
          />
        </form>
      </Form>

      <RagIndexHealthGroup
        bucketSegments={s.bucketSegments}
        bucketTotalDocs={s.bucketTotalDocs}
        bucketsData={s.bucketsData}
        canReindex={s.canReindex}
        indexedChunks={s.indexedChunks}
        indexedDocs={s.indexedDocs}
        lastIndexedAt={s.lastIndexedAt}
        lastResult={s.lastResult}
        onReindex={s.onReindex}
        permissionLabel={s.permissionLabel}
        progressPct={s.progressPct}
        reindexPending={s.reindexPending}
        reindexProgress={s.reindexProgress}
      />

      <SettingsDisclosure
        badge={
          <Badge className="tabular-nums" size="sm" variant="secondary">
            {`${s.providerName} · ${s.indexedDimensions}d`}
          </Badge>
        }
        description={t("settings.techDiagnosticsDesc")}
        onOpenChange={setDiagOpen}
        open={diagOpen}
        settingId="rag-tech-diagnostics"
        title={t("settings.techDiagnosticsTitle")}
      >
        <RagDiagnosticsRows
          indexedChunks={s.indexedChunks}
          indexedDimensions={s.indexedDimensions}
          indexedDocs={s.indexedDocs}
          lastIndexedAt={s.lastIndexedAt}
          modelName={s.modelName}
          providerName={s.providerName}
          ragDiagnostics={s.ragDiagnostics}
          spaceCount={s.spaceCount}
          summaryPending={s.summaryPending}
          tagCount={s.tagCount}
          totalDocs={s.totalDocs}
        />
      </SettingsDisclosure>
    </div>
  );
}
