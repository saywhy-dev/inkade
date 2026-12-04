import {
  AI_PROVIDER_DEFAULTS,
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
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@inkade/ui";
import { KeyMinimalisticIcon } from "@solar-icons/react/linear/key-minimalistic";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import type { UseFormReturn } from "react-hook-form";
import type { AiFormValues } from "./intelligence-form.ts";
import { SettingRow, SettingsGroup } from "./SettingRow.tsx";

export interface AiGatewaySectionProps {
  readonly form: UseFormReturn<AiFormValues>;
  readonly canReindex: boolean;
  readonly permissionLabel: string;
  readonly aiProvider: AiProviderPreset;
  readonly aiClearKey: boolean;
  readonly aiSettings: AiSettingsRecord | undefined;
  readonly isLlmConfigured: boolean;
  readonly saveAiPending: boolean;
  readonly onProviderChange: (next: AiProviderPreset) => void;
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

  return (
    <SettingRow description={t("settings.aiApiKeyDesc")} layout="vertical" title={t("settings.aiApiKeyTitle")}>
      <div className="grid gap-3 sm:grid-cols-3">
        <FormField
          control={form.control}
          name="apiKeyDraft"
          render={({ field }) => (
            <FormItem className="gap-1 sm:col-span-2">
              <div className="flex items-center gap-1.5">
                <FormControl>
                  <Input
                    aria-label={t("settings.aiApiKeyTitle")}
                    autoComplete="new-password"
                    className="flex-1"
                    disabled={!canReindex}
                    onBlur={field.onBlur}
                    onChange={(e) => {
                      form.setValue("clearApiKey", false, { shouldDirty: true });
                      field.onChange(e);
                    }}
                    placeholder={
                      aiSettings?.hasApiKey && aiSettings.apiKeyMasked && !aiClearKey
                        ? t("settings.aiApiKeyMaskedPlaceholder", { masked: aiSettings.apiKeyMasked })
                        : t("settings.aiApiKeyEmptyPlaceholder")
                    }
                    size="sm"
                    startAddon={<KeyMinimalisticIcon className="size-3.5 text-muted-foreground" />}
                    type="password"
                    value={field.value}
                  />
                </FormControl>
                {aiSettings?.hasApiKey && !aiClearKey && (
                  <Button
                    aria-label={t("settings.aiClearKeyAction")}
                    disabled={!canReindex}
                    onClick={() => {
                      form.setValue("apiKeyDraft", "", { shouldDirty: true });
                      form.setValue("clearApiKey", true, { shouldDirty: true });
                    }}
                    size="sm"
                    title={t("settings.aiClearKeyAction")}
                    type="button"
                    variant="outline"
                  >
                    <TrashBinMinimalisticIcon className="size-3.5" />
                    <span>{t("settings.aiClearKeyAction")}</span>
                  </Button>
                )}
              </div>
              {aiClearKey && <p className="text-[11px] text-warning-foreground">{t("settings.aiKeyWillBeCleared")}</p>}
              <FormMessage />
            </FormItem>
          )}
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
          <p className="text-xs text-warning-foreground">{t("settings.aiAdminOnlyHint", { permission: permissionLabel })}</p>
        ) : (
          <p className="text-xs text-muted-foreground">{t("settings.aiSecurityProxyNote")}</p>
        )}
        <Button disabled={!canReindex} loading={saveAiPending} size="sm" type="submit">
          <span>{saveAiPending ? t("settings.aiSavingAction") : t("settings.aiSaveAction")}</span>
        </Button>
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
  return (
    <SettingRow
      description={aiProvider === "ollama" ? t("settings.aiEndpointOllamaNote") : t("settings.aiEndpointDesc")}
      layout="vertical"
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
  const { form, canReindex, isLlmConfigured, onProviderChange } = props;

  return (
    <SettingsGroup description={t("settings.aiGroupDesc")} title={t("settings.aiGroupTitle")}>
      <SettingRow
        badge={isLlmConfigured ? <Badge size="sm" variant="success">{t("settings.aiStatusConfigured")}</Badge> : <Badge size="sm" variant="secondary">{t("settings.aiStatusDisabled")}</Badge>}
        description={t("settings.aiEnableDesc")}
        title={t("settings.aiEnableTitle")}
      >
        <FormField
          control={form.control}
          name="enabled"
          render={({ field }) => (
            <Switch aria-label={t("settings.aiEnableTitle")} checked={field.value} disabled={!canReindex} onCheckedChange={(checked) => field.onChange(Boolean(checked))} />
          )}
        />
      </SettingRow>

      <SettingRow description={t("settings.aiProviderDesc")} title={t("settings.aiProviderTitle")}>
        <div className="w-52">
          <FormField
            control={form.control}
            name="provider"
            render={({ field }) => (
              <Select
                disabled={!canReindex}
                onValueChange={(value) => {
                  if (value === "openai" || value === "anthropic" || value === "deepseek" || value === "ollama" || value === "custom") {
                    onProviderChange(value);
                  }
                }}
                value={field.value}
              >
                <SelectTrigger aria-label={t("settings.aiProviderTitle")} size="sm"><SelectValue /></SelectTrigger>
                <SelectPopup>
                  <SelectItem value="openai">{t("settings.aiProviderOpenAI")}</SelectItem>
                  <SelectItem value="anthropic">{t("settings.aiProviderAnthropic")}</SelectItem>
                  <SelectItem value="deepseek">{t("settings.aiProviderDeepSeek")}</SelectItem>
                  <SelectItem value="ollama">{t("settings.aiProviderOllama")}</SelectItem>
                  <SelectItem value="custom">{t("settings.aiProviderCustom")}</SelectItem>
                </SelectPopup>
              </Select>
            )}
          />
        </div>
      </SettingRow>

      <AiGatewayEndpointRow aiProvider={props.aiProvider} canReindex={canReindex} form={form} />
      <AiGatewayCredentialsRow {...props} />
    </SettingsGroup>
  );
}
