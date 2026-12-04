import { useInkadeTranslation } from "@inkade/i18n";
import { CopyButton, Form } from "@inkade/ui";
import type React from "react";
import { AiGatewaySection } from "./AiGatewaySection.tsx";
import { EmbeddingConfigSection } from "./EmbeddingConfigSection.tsx";
import { RagIndexStatusSection } from "./RagIndexStatusSection.tsx";
import { SettingsSectionHeader } from "./SettingRow.tsx";
import { useIntelligenceSettings } from "./useIntelligenceSettings.ts";

export function IntelligenceSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const s = useIntelligenceSettings();

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        actions={
          <CopyButton
            copiedLabel={t("settings.diagnosticsCopied")}
            label={t("settings.copyDiagnostics")}
            showLabel
            size="sm"
            value={s.ragDiagnostics}
            variant="outline"
          />
        }
        description={t("settings.sectionRagDesc")}
        title={t("settings.sectionRagLabel")}
      />

      <RagIndexStatusSection
        bucketSegments={s.bucketSegments}
        bucketTotalDocs={s.bucketTotalDocs}
        bucketsData={s.bucketsData}
        canReindex={s.canReindex}
        indexedChunks={s.indexedChunks}
        indexedDimensions={s.indexedDimensions}
        indexedDocs={s.indexedDocs}
        lastIndexedAt={s.lastIndexedAt}
        lastResult={s.lastResult}
        modelName={s.modelName}
        onReindex={s.onReindex}
        permissionLabel={s.permissionLabel}
        progressPct={s.progressPct}
        providerName={s.providerName}
        reindexPending={s.reindexPending}
        reindexProgress={s.reindexProgress}
        spaceCount={s.spaceCount}
        summaryPending={s.summaryPending}
        tagCount={s.tagCount}
        totalDocs={s.totalDocs}
      />

      <Form {...s.aiForm}>
        <form className="flex flex-col gap-6" noValidate onSubmit={(e) => void s.onAiSubmit(e)}>
          <EmbeddingConfigSection
            aiSettings={s.aiSettings}
            canReindex={s.canReindex}
            embClearKey={s.embClearKey}
            embProvider={s.embProvider}
            form={s.aiForm}
            lastEmbTest={s.lastEmbTest}
            onEmbeddingProviderChange={s.onEmbeddingProviderChange}
            onTestEmbedding={s.onTestEmbedding}
            testEmbPending={s.testEmbPending}
          />
          <AiGatewaySection
            aiClearKey={s.aiClearKey}
            aiProvider={s.aiProvider}
            aiSettings={s.aiSettings}
            canReindex={s.canReindex}
            form={s.aiForm}
            isLlmConfigured={s.isLlmConfigured}
            onProviderChange={s.onProviderChange}
            permissionLabel={s.permissionLabel}
            saveAiPending={s.saveAiPending}
          />
        </form>
      </Form>
    </div>
  );
}
