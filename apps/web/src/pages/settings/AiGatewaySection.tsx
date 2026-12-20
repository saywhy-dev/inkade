import {
  AI_PROVIDER_DEFAULTS,
  AI_PROVIDER_PRESETS,
  type AiProviderPreset,
  type AiSettingsRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
  GridDisclosure,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SettingsGroup,
  Switch,
} from "@inkade/ui";
import type React from "react";
import type { UseFormReturn } from "react-hook-form";
import type { AiFormValues } from "./intelligence-form.ts";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { MaskedSecretField } from "./shared/MaskedSecretField.tsx";

export interface AiGatewaySectionProps {
  readonly form: UseFormReturn<AiFormValues>;
  readonly canReindex: boolean;
  readonly permissionLabel: string;
  readonly aiEnabled: boolean;
  readonly aiProvider: AiProviderPreset;
  readonly aiClearKey: boolean;
  readonly aiSettings: AiSettingsRecord | undefined;
  readonly isLlmConfigured: boolean;
  readonly saveAiPending: boolean;
  readonly onProviderChange: (next: AiProviderPreset) => void;
  readonly onToggleAiEnabled?: ((enabled: boolean) => void) | undefined;
}

function AiGatewayCredentialsRow({
  form,
  canReindex,
  permissionLabel,
  aiClearKey,
  aiSettings,
  saveAiPending,
}: Pick<
  AiGatewaySectionProps,
  "form" | "canReindex" | "permissionLabel" | "aiClearKey" | "aiSettings" | "saveAiPending"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();

  return (
    <SettingRow
      description={t("settings.aiApiKeyDesc")}
      highlighted={highlightedSettingId === "ai-api-key"}
      layout="vertical"
      settingId="ai-api-key"
      title={t("settings.aiApiKeyTitle")}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <MaskedSecretField
          ariaLabel={t("settings.aiApiKeyTitle")}
          clearActionLabel={t("settings.aiClearKeyAction")}
          clearFieldName="clearApiKey"
          clearPendingNotice={t("settings.aiKeyWillBeCleared")}
          disabled={!canReindex}
          draftFieldName="apiKeyDraft"
          form={form}
          hasStoredKey={Boolean(aiSettings?.hasApiKey)}
          isClearingKey={aiClearKey}
          itemClassName="gap-1 sm:col-span-2"
          maskedKey={aiSettings?.apiKeyMasked}
        />
        <FormField
          control={form.control}
          name="temperature"
          render={({ field }) => (
            <FormItem className="gap-1">
              <span className="text-[11px] font-medium text-muted-foreground">{t("settings.aiTemperatureLabel")}</span>
              <FormControl>
                <Input aria-label={t("settings.aiTemperatureLabel")} disabled={!canReindex} max="2" min="0" size="sm" step="0.1" type="number" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        {!canReindex ? (
          <p className="text-xs text-warning-text">{t("settings.aiAdminOnlyHint", { permission: permissionLabel })}</p>
        ) : (
          <p className="text-xs text-muted-foreground">{t("settings.aiSecurityProxyNote")}</p>
        )}
        <div className="flex items-center gap-1.5">
          {form.formState.isDirty ? (
            <Button
              disabled={!canReindex || saveAiPending}
              onClick={() => form.reset()}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t("settings.aiDiscardChangesAction")}
            </Button>
          ) : null}
          <Button disabled={!canReindex || !form.formState.isDirty} loading={saveAiPending} size="sm" type="submit">
            <span>{saveAiPending ? t("settings.aiSavingAction") : t("settings.aiSaveAction")}</span>
          </Button>
        </div>
      </div>
    </SettingRow>
  );
}

function AiGatewayEndpointRow({
  form,
  canReindex,
  aiProvider,
}: Pick<AiGatewaySectionProps, "form" | "canReindex" | "aiProvider">): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  return (
    <SettingRow
      description={aiProvider === AI_PROVIDER_PRESETS.byKey.Ollama ? t("settings.aiEndpointOllamaNote") : t("settings.aiEndpointDesc")}
      highlighted={highlightedSettingId === "ai-endpoint"}
      layout="vertical"
      settingId="ai-endpoint"
      title={t("settings.aiEndpointTitle")}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <FormField
          control={form.control}
          name="baseUrl"
          render={({ field }) => (
            <FormItem className="gap-1 sm:col-span-2">
              <span className="text-[11px] font-medium text-muted-foreground">{t("settings.aiBaseUrlLabel")}</span>
              <FormControl>
                <Input aria-label={t("settings.aiBaseUrlLabel")} disabled={!canReindex} placeholder={AI_PROVIDER_DEFAULTS.openai.baseUrl} size="sm" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="model"
          render={({ field }) => (
            <FormItem className="gap-1">
              <span className="text-[11px] font-medium text-muted-foreground">{t("settings.aiModelLabel")}</span>
              <FormControl>
                <Input aria-label={t("settings.aiModelLabel")} disabled={!canReindex} placeholder={AI_PROVIDER_DEFAULTS.openai.model} size="sm" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
    </SettingRow>
  );
}

export function AiGatewaySection(props: AiGatewaySectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const { form, canReindex, aiEnabled, aiProvider, isLlmConfigured, onProviderChange } = props;

  const isGatewayExpanded =
    aiEnabled ||
    highlightedSettingId === "ai-provider" ||
    highlightedSettingId === "ai-endpoint" ||
    highlightedSettingId === "ai-api-key";

  const aiProviderLabels: Readonly<Record<AiProviderPreset, string>> = {
    openai: t("settings.aiProviderOpenAI"),
    anthropic: t("settings.aiProviderAnthropic"),
    deepseek: t("settings.aiProviderDeepSeek"),
    ollama: t("settings.aiProviderOllama"),
    custom: t("settings.aiProviderCustom"),
  };

  return (
    <SettingsGroup description={t("settings.aiGroupDesc")} title={t("settings.aiGroupTitle")}>
      <SettingRow
        badge={
          isLlmConfigured ? (
            <Badge size="sm" variant="success">{t("settings.aiStatusConfigured")}</Badge>
          ) : (
            <Badge size="sm" variant="secondary">{t("settings.aiStatusDisabled")}</Badge>
          )
        }
        description={t("settings.aiEnableDesc")}
        highlighted={highlightedSettingId === "ai-enable"}
        settingId="ai-enable"
        title={t("settings.aiEnableTitle")}
      >
        <FormField
          control={form.control}
          name="enabled"
          render={({ field }) => (
            <Switch
              aria-label={t("settings.aiEnableTitle")}
              checked={field.value}
              disabled={!canReindex || props.saveAiPending}
              onCheckedChange={(checked) => {
                const next = Boolean(checked);
                if (props.onToggleAiEnabled) {
                  props.onToggleAiEnabled(next);
                } else {
                  field.onChange(next);
                }
              }}
            />
          )}
        />
      </SettingRow>

      <GridDisclosure duration="quick" open={isGatewayExpanded}>
        <div className="divide-y divide-border/70 border-t border-border/70">
          <SettingRow
            description={t("settings.aiProviderDesc")}
            highlighted={highlightedSettingId === "ai-provider"}
            settingId="ai-provider"
            title={t("settings.aiProviderTitle")}
          >
            <FormField
              control={form.control}
              name="provider"
              render={({ field }) => (
                <Select<AiProviderPreset>
                  disabled={!canReindex}
                  onValueChange={(value) => {
                    if (value && (AI_PROVIDER_PRESETS.values as readonly string[]).includes(value)) {
                      onProviderChange(value);
                    }
                  }}
                  value={field.value}
                >
                  <SelectTrigger aria-label={t("settings.aiProviderTitle")} className="min-w-52 sm:min-w-60" size="sm">
                    <SelectValue>{aiProviderLabels[field.value]}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {AI_PROVIDER_PRESETS.values.map((preset) => (
                      <SelectItem key={preset} value={preset}>
                        {aiProviderLabels[preset]}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              )}
            />
          </SettingRow>

          <AiGatewayEndpointRow aiProvider={aiProvider} canReindex={canReindex} form={form} />

          <AiGatewayCredentialsRow {...props} />
        </div>
      </GridDisclosure>
    </SettingsGroup>
  );
}
