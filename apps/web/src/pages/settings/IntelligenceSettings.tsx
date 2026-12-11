import { useInkadeTranslation } from "@inkade/i18n";
import {
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  Form,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { ChevronDownIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useState } from "react";
import { AiGatewaySection } from "./AiGatewaySection.tsx";
import { EmbeddingConfigSection } from "./EmbeddingConfigSection.tsx";
import { RagIndexStatusSection } from "./RagIndexStatusSection.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { useIntelligenceSettings } from "./useIntelligenceSettings.ts";

export function IntelligenceSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const s = useIntelligenceSettings();
  const [diagOpen, setDiagOpen] = useState(highlightedSettingId === "rag-reindex");

  useEffect(() => {
    if (highlightedSettingId === "rag-reindex") setDiagOpen(true);
  }, [highlightedSettingId]);

  const isDiagExpanded = diagOpen || highlightedSettingId === "rag-reindex";

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionRagDesc")}
        title={t("settings.sectionRagLabel")}
      />

      <Form {...s.aiForm}>
        <form className="flex flex-col gap-6" noValidate onSubmit={(e) => void s.onAiSubmit(e)}>
          <AiGatewaySection
            aiClearKey={s.aiClearKey}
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
            testEmbPending={s.testEmbPending}
          />
        </form>
      </Form>

      <Collapsible onOpenChange={setDiagOpen} open={isDiagExpanded}>
        <SettingsGroup>
          <CollapsibleTrigger
            render={
              <button
                className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/40 sm:px-5"
                data-testid="rag-diagnostics-toggle"
                type="button"
              />
            }
          >
            <span className="inline-flex items-center gap-2">
              <SparklesIcon className="size-4 text-muted-foreground" />
              <span>{t("settings.ragDiagnosticsToggle")}</span>
            </span>
            <ChevronDownIcon
              className={cn("size-4 text-muted-foreground transition-transform", isDiagExpanded && "rotate-180")}
            />
          </CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-4 border-t border-border/60 p-4 sm:p-5">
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
            <div className="flex justify-end">
              <CopyButton
                copiedLabel={t("settings.diagnosticsCopied")}
                label={t("settings.copyDiagnostics")}
                showLabel
                size="xs"
                value={s.ragDiagnostics}
                variant="outline"
              />
            </div>
          </CollapsibleContent>
        </SettingsGroup>
      </Collapsible>
    </div>
  );
}
