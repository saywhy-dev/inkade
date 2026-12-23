import { EMBEDDING_PROVIDER_PRESETS } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Form,
  InlineCallout,
  SettingsDisclosure,
  SettingsSectionHeader,
} from "@inkade/ui";
import { ExternalLinkIcon } from "@inkade/ui/icons";
import { useRouter } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { useUnsavedChangesBlocker } from "../../features/shell/navigation.ts";
import { AiGatewaySection } from "./AiGatewaySection.tsx";
import { EmbeddingConfigSection } from "./EmbeddingConfigSection.tsx";
import { PersonalPromptTemplatesSection } from "./PersonalPromptTemplatesSection.tsx";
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
  const router = useRouter({ warn: false });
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

      <InlineCallout
        actions={
          <Button
            onClick={() => {
              if (router) void router.navigate({ params: { section: "integrations" }, to: "/settings/$section" });
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            <ExternalLinkIcon className="size-3.5" />
            <span>{t("settings.intelligenceExternalAiLink")}</span>
          </Button>
        }
        testId="intelligence-privacy-boundary-note"
        tone="info"
      >
        <div className="flex flex-col gap-1">
          <span>{t("settings.intelligenceExternalAiHint")}</span>
          <span>
            {s.embProvider === EMBEDDING_PROVIDER_PRESETS.byKey.Local && !s.aiEnabled
              ? t("settings.intelligencePrivacyLocalOnly")
              : t("settings.intelligencePrivacyNote")}
          </span>
          <span>{`${t("settings.intelligenceFallbackSearchNote")} ${t("settings.intelligenceSavePreservesOldNote")}`}</span>
        </div>
      </InlineCallout>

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
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/20 px-4 py-3 sm:px-5"
            data-testid="intelligence-unified-save-bar"
          >
            {!s.canReindex ? (
              <p className="text-xs text-warning-text">{t("settings.aiAdminOnlyHint", { permission: s.permissionLabel })}</p>
            ) : (
              <p className="text-xs text-muted-foreground">{t("settings.aiSecurityProxyNote")}</p>
            )}
            <div className="flex items-center gap-1.5">
              {s.aiForm.formState.isDirty ? (
                <Button
                  disabled={!s.canReindex || s.saveAiPending}
                  onClick={() => s.aiForm.reset()}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("settings.aiDiscardChangesAction")}
                </Button>
              ) : null}
              <Button disabled={!s.canReindex || !s.aiForm.formState.isDirty} loading={s.saveAiPending} size="sm" type="submit">
                <span>{s.saveAiPending ? t("settings.aiSavingAction") : t("settings.aiSaveAction")}</span>
              </Button>
            </div>
          </div>
        </form>
      </Form>

      <PersonalPromptTemplatesSection />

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
          bucketTotalDocs={s.bucketTotalDocs}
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
