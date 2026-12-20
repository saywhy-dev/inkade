import {
  AI_PROVIDER_DEFAULTS,
  EMBEDDING_PROVIDER_DEFAULTS,
  EMBEDDING_PROVIDER_PRESETS,
  type AiSettingsRecord,
  type EmbeddingProviderPreset,
  type TestEmbeddingResult,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  CopyButton,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
  GridDisclosure,
  Input,
  resolveUserFacingError,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SettingsGroup,
} from "@inkade/ui";
import { AlertTriangleIcon, CheckCircleIcon, PlugIcon } from "@inkade/ui/icons";
import type React from "react";
import type { UseFormReturn } from "react-hook-form";
import type { AiFormValues } from "./intelligence-form.ts";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { MaskedSecretField } from "./shared/MaskedSecretField.tsx";

export interface EmbeddingConfigSectionProps {
  readonly form: UseFormReturn<AiFormValues>;
  readonly canReindex: boolean;
  readonly embProvider: EmbeddingProviderPreset;
  readonly embClearKey: boolean;
  readonly aiSettings: AiSettingsRecord | undefined;
  readonly saveAiPending: boolean;
  readonly testEmbPending: boolean;
  readonly lastEmbTest: TestEmbeddingResult | null;
  readonly onEmbeddingProviderChange: (next: EmbeddingProviderPreset) => void;
  readonly onTestEmbedding: () => void;
}

function EmbeddingEndpointInputs({
  form,
  canReindex,
  embProvider,
}: {
  readonly form: UseFormReturn<AiFormValues>;
  readonly canReindex: boolean;
  readonly embProvider: EmbeddingProviderPreset;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <FormField
        control={form.control}
        name="embeddingBaseUrl"
        render={({ field }) => (
          <FormItem className="gap-1 sm:col-span-2">
            <span className="text-[11px] font-medium text-muted-foreground">{t("settings.embBaseUrlLabel")}</span>
            <FormControl>
              <Input
                aria-label={t("settings.embBaseUrlLabel")}
                disabled={!canReindex || embProvider === EMBEDDING_PROVIDER_PRESETS.byKey.Local}
                placeholder={EMBEDDING_PROVIDER_DEFAULTS[embProvider].baseUrl || AI_PROVIDER_DEFAULTS.openai.baseUrl}
                size="sm"
                {...field}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name="embeddingModel"
        render={({ field }) => (
          <FormItem className="gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">{t("settings.embModelLabel")}</span>
            <FormControl>
              <Input
                aria-label={t("settings.embModelLabel")}
                disabled={!canReindex || embProvider === EMBEDDING_PROVIDER_PRESETS.byKey.Local}
                placeholder={EMBEDDING_PROVIDER_DEFAULTS[embProvider].model}
                size="sm"
                {...field}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  );
}

function EmbeddingFooterBar({
  canReindex,
  isDirty,
  testEmbPending,
  saveAiPending,
  lastEmbTest,
  onTestEmbedding,
  onDiscard,
}: {
  readonly canReindex: boolean;
  readonly isDirty: boolean;
  readonly testEmbPending: boolean;
  readonly saveAiPending: boolean;
  readonly lastEmbTest: TestEmbeddingResult | null;
  readonly onTestEmbedding: () => void;
  readonly onDiscard: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const resolvedEmbError =
    lastEmbTest && !lastEmbTest.ok && lastEmbTest.message?.trim()
      ? resolveUserFacingError(lastEmbTest.message.trim())
      : null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={!canReindex}
          loading={testEmbPending}
          onClick={onTestEmbedding}
          size="sm"
          type="button"
          variant="outline"
        >
          <PlugIcon className="size-3.5" />
          <span>{testEmbPending ? t("settings.embTestingAction") : t("settings.embTestAction")}</span>
        </Button>
        {lastEmbTest ? (
          lastEmbTest.ok ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-success-text tabular-nums">
              <CheckCircleIcon className="size-3.5" />
              {t("settings.embTestSuccess", {
                dimensions: lastEmbTest.dimensions,
                latencyMs: lastEmbTest.latencyMs,
                model: lastEmbTest.model,
              })}
            </span>
          ) : (
            <div
              className="flex flex-col gap-1 text-xs text-destructive-text"
              role="alert"
            >
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangleIcon className="size-3.5 shrink-0" />
                <span>
                  {resolvedEmbError
                    ? `${t("settings.embTestFailedToast")}: ${resolvedEmbError.description}`
                    : t("settings.embTestFailedToast")}
                </span>
              </span>
              {resolvedEmbError?.technicalDetail ? (
                <details className="pl-5 text-[11px] text-muted-foreground">
                  <summary className="cursor-pointer select-none">{t("common.errorTechnicalDetails")}</summary>
                  <div className="mt-1 flex flex-col gap-1.5">
                    <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono">
                      {resolvedEmbError.technicalDetail}
                    </pre>
                    <div className="flex justify-end">
                      <CopyButton
                        copiedLabel={t("errors.technicalDetailsCopied")}
                        label={t("errors.copyTechnicalDetails")}
                        showLabel
                        size="xs"
                        value={resolvedEmbError.technicalDetail}
                        variant="outline"
                      />
                    </div>
                  </div>
                </details>
              ) : null}
            </div>
          )
        ) : null}
      </div>

      {isDirty ? (
        <div className="flex items-center gap-1.5">
          <Button
            disabled={!canReindex || testEmbPending || saveAiPending}
            onClick={onDiscard}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("settings.aiDiscardChangesAction")}
          </Button>
          <Button disabled={!canReindex} loading={saveAiPending} size="sm" type="submit">
            {t("common.save")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function EmbeddingConfigSection(props: EmbeddingConfigSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const {
    form,
    canReindex,
    embProvider,
    embClearKey,
    aiSettings,
    saveAiPending,
    testEmbPending,
    lastEmbTest,
    onEmbeddingProviderChange,
    onTestEmbedding,
  } = props;

  const isExternalProvider = embProvider !== EMBEDDING_PROVIDER_PRESETS.byKey.Local;
  const embeddingProviderLabels: Readonly<Record<EmbeddingProviderPreset, string>> = {
    local: t("settings.embProviderLocal"),
    ollama: t("settings.embProviderOllama"),
    openai: t("settings.embProviderOpenAI"),
    "openai-compatible": t("settings.embProviderCustom"),
  };

  return (
    <SettingsGroup description={t("settings.embConfigDesc")} title={t("settings.embConfigTitle")}>
      <SettingRow
        description={t("settings.embProviderDesc")}
        highlighted={highlightedSettingId === "embedding-provider"}
        settingId="embedding-provider"
        title={t("settings.embProviderLabel")}
      >
        <FormField
          control={form.control}
          name="embeddingProvider"
          render={({ field }) => (
            <Select<EmbeddingProviderPreset>
              disabled={!canReindex}
              onValueChange={(value) => {
                if (value && (EMBEDDING_PROVIDER_PRESETS.values as readonly string[]).includes(value)) {
                  onEmbeddingProviderChange(value);
                }
              }}
              value={field.value}
            >
              <SelectTrigger aria-label={t("settings.embProviderLabel")} className="min-w-52 sm:min-w-60" size="sm">
                <SelectValue>{embeddingProviderLabels[field.value]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {EMBEDDING_PROVIDER_PRESETS.values.map((preset) => (
                  <SelectItem key={preset} value={preset}>
                    {embeddingProviderLabels[preset]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          )}
        />
      </SettingRow>

      <GridDisclosure duration="quick" open={isExternalProvider}>
        <div className="divide-y divide-border/70 border-t border-border/70">
          <SettingRow
            description={embProvider === EMBEDDING_PROVIDER_PRESETS.byKey.Ollama ? t("settings.aiEndpointOllamaNote") : t("settings.aiEndpointDesc")}
            highlighted={highlightedSettingId === "embedding-endpoint"}
            layout="vertical"
            settingId="embedding-endpoint"
            title={t("settings.aiEndpointTitle")}
          >
            <EmbeddingEndpointInputs canReindex={canReindex} embProvider={embProvider} form={form} />

            <MaskedSecretField
              ariaLabel={t("settings.embApiKeyLabel")}
              clearActionLabel={t("settings.embClearKeyAction")}
              clearFieldName="clearEmbeddingApiKey"
              clearPendingNotice={t("settings.embKeyWillBeCleared")}
              disabled={!canReindex}
              draftFieldName="embeddingApiKeyDraft"
              fieldLabel={t("settings.embApiKeyLabel")}
              form={form}
              hasStoredKey={Boolean(aiSettings?.hasEmbeddingApiKey)}
              isClearingKey={embClearKey}
              itemClassName="gap-1 pt-2"
              maskedKey={aiSettings?.embeddingApiKeyMasked}
            />
          </SettingRow>
        </div>
      </GridDisclosure>

      <EmbeddingFooterBar
        canReindex={canReindex}
        isDirty={form.formState.isDirty}
        lastEmbTest={lastEmbTest}
        onDiscard={() => form.reset()}
        onTestEmbedding={onTestEmbedding}
        saveAiPending={saveAiPending}
        testEmbPending={testEmbPending}
      />
    </SettingsGroup>
  );
}
