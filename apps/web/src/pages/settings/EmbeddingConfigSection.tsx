import {
  AI_PROVIDER_DEFAULTS,
  EMBEDDING_PROVIDER_DEFAULTS,
  type AiSettingsRecord,
  type EmbeddingProviderPreset,
  type TestEmbeddingResult,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SettingsGroup,
} from "@inkade/ui";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { KeyMinimalisticIcon } from "@solar-icons/react/linear/key-minimalistic";
import { PlugCircleIcon } from "@solar-icons/react/linear/plug-circle";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import type { UseFormReturn } from "react-hook-form";
import type { AiFormValues } from "./intelligence-form.ts";
import { useHighlightedSettingId } from "./settings-search-context.tsx";

export interface EmbeddingConfigSectionProps {
  readonly form: UseFormReturn<AiFormValues>;
  readonly canReindex: boolean;
  readonly embProvider: EmbeddingProviderPreset;
  readonly embClearKey: boolean;
  readonly aiSettings: AiSettingsRecord | undefined;
  readonly testEmbPending: boolean;
  readonly lastEmbTest: TestEmbeddingResult | null;
  readonly onEmbeddingProviderChange: (next: EmbeddingProviderPreset) => void;
  readonly onTestEmbedding: () => void;
}

function EmbeddingApiKeyField({
  form,
  canReindex,
  embClearKey,
  aiSettings,
}: Pick<EmbeddingConfigSectionProps, "form" | "canReindex" | "embClearKey" | "aiSettings">): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <FormField
      control={form.control}
      name="embeddingApiKeyDraft"
      render={({ field }) => (
        <FormItem className="gap-1 pt-2">
          <span className="text-[11px] font-medium text-muted-foreground">{t("settings.embApiKeyLabel")}</span>
          <div className="flex items-center gap-1.5">
            <FormControl>
              <Input
                aria-label={t("settings.embApiKeyLabel")}
                autoComplete="new-password"
                className="flex-1"
                disabled={!canReindex}
                onBlur={field.onBlur}
                onChange={(e) => {
                  form.setValue("clearEmbeddingApiKey", false, { shouldDirty: true });
                  field.onChange(e);
                }}
                placeholder={
                  aiSettings?.hasEmbeddingApiKey && aiSettings.embeddingApiKeyMasked && !embClearKey
                    ? t("settings.aiApiKeyMaskedPlaceholder", { masked: aiSettings.embeddingApiKeyMasked })
                    : t("settings.aiApiKeyEmptyPlaceholder")
                }
                size="sm"
                startAddon={<KeyMinimalisticIcon className="size-3.5 text-muted-foreground" />}
                type="password"
                value={field.value}
              />
            </FormControl>
            {aiSettings?.hasEmbeddingApiKey && !embClearKey ? (
              <Button
                aria-label={t("settings.embClearKeyAction")}
                disabled={!canReindex}
                onClick={() => {
                  form.setValue("embeddingApiKeyDraft", "", { shouldDirty: true });
                  form.setValue("clearEmbeddingApiKey", true, { shouldDirty: true });
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                <TrashBinMinimalisticIcon className="size-3.5" />
                <span>{t("settings.embClearKeyAction")}</span>
              </Button>
            ) : null}
          </div>
          {embClearKey ? <p className="text-[11px] text-warning-text">{t("settings.embKeyWillBeCleared")}</p> : null}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

function EmbeddingEndpointFields(
  props: Pick<EmbeddingConfigSectionProps, "form" | "canReindex" | "embProvider" | "embClearKey" | "aiSettings">,
): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { form, canReindex, embProvider } = props;

  return (
    <>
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
                  disabled={!canReindex || embProvider === "local"}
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
                  disabled={!canReindex || embProvider === "local"}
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
      {embProvider !== "local" ? <EmbeddingApiKeyField {...props} /> : null}
    </>
  );
}

export function EmbeddingConfigSection(props: EmbeddingConfigSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const { form, canReindex, embProvider, testEmbPending, lastEmbTest, onEmbeddingProviderChange, onTestEmbedding } = props;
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
            <Select
              disabled={!canReindex}
              onValueChange={(value) => {
                if (value === "local" || value === "ollama" || value === "openai" || value === "openai-compatible") {
                  onEmbeddingProviderChange(value);
                }
              }}
              value={field.value}
            >
              <SelectTrigger aria-label={t("settings.embProviderLabel")} className="w-52" size="sm">
                <SelectValue>{embeddingProviderLabels[field.value]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="local">{embeddingProviderLabels.local}</SelectItem>
                <SelectItem value="ollama">{embeddingProviderLabels.ollama}</SelectItem>
                <SelectItem value="openai">{embeddingProviderLabels.openai}</SelectItem>
                <SelectItem value="openai-compatible">{embeddingProviderLabels["openai-compatible"]}</SelectItem>
              </SelectPopup>
            </Select>
          )}
        />
      </SettingRow>

      <SettingRow
        description={embProvider === "ollama" ? t("settings.aiEndpointOllamaNote") : t("settings.aiEndpointDesc")}
        layout="vertical"
        title={t("settings.aiEndpointTitle")}
      >
        <EmbeddingEndpointFields {...props} />
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <Button disabled={!canReindex} loading={testEmbPending} onClick={onTestEmbedding} size="sm" type="button" variant="outline">
            <PlugCircleIcon className="size-3.5" />
            <span>{testEmbPending ? t("settings.embTestingAction") : t("settings.embTestAction")}</span>
          </Button>
          {lastEmbTest ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-success-text tabular-nums">
              <CheckCircleIcon className="size-3.5" />
              {t("settings.embTestSuccess", { dimensions: lastEmbTest.dimensions, latencyMs: lastEmbTest.latencyMs, model: lastEmbTest.model })}
            </span>
          ) : null}
        </div>
      </SettingRow>
    </SettingsGroup>
  );
}
