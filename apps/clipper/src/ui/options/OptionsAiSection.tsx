import { useInkadeTranslation } from "@inkade/i18n";
import {
  InlineCallout,
  KbdChordGroup,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui/composites";
import {
  Badge,
  Button,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  GridDisclosure,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@inkade/ui/primitives";
import { EyeIcon, EyeOffIcon, PlugIcon, SaveIcon } from "@inkade/ui/icons";
import { useState, type FormEvent } from "react";
import { useWatch, type UseFormReturn } from "react-hook-form";
import {
  AI_PROVIDER_REGISTRY,
  AI_PROVIDERS,
  isAiProviderKind,
  isLocalOpenAiCompatibleEndpoint,
} from "../../shared/clipper-catalog.ts";
import type { ClipperAiProviderKind } from "../../shared/storage/types.ts";
import type { AiFormValues } from "./useOptionsQueueAndAi.ts";

export interface OptionsAiSectionProps {
  readonly form: UseFormReturn<AiFormValues>;
  readonly testingAi: boolean;
  readonly onProviderChange: (kind: ClipperAiProviderKind) => void;
  readonly onTestAi: () => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function OptionsAiSection({
  form,
  testingAi,
  onProviderChange,
  onTestAi,
  onSubmit,
}: OptionsAiSectionProps) {
  const { t } = useInkadeTranslation();
  const [showAiKey, setShowAiKey] = useState(false);

  const watchedAiEnabled = useWatch({ control: form.control, name: "aiEnabled" });
  const watchedAiKind = useWatch({ control: form.control, name: "aiKind" });
  const watchedAiBaseUrl = useWatch({ control: form.control, name: "aiBaseUrl" });
  const watchedAiModel = useWatch({ control: form.control, name: "aiModel" });
  const watchedAiApiKey = useWatch({ control: form.control, name: "aiApiKey" });

  const aiKindLabel = t(AI_PROVIDER_REGISTRY[watchedAiKind].labelKey);
  const isLocalKeyOptional = isLocalOpenAiCompatibleEndpoint(watchedAiKind, watchedAiBaseUrl);
  const canTestAi =
    Boolean(watchedAiModel.trim()) && (Boolean(watchedAiApiKey.trim()) || isLocalKeyOptional);

  return (
    <div className="flex flex-col gap-5" data-testid="options-ai-section">
      <SettingsSectionHeader
        actions={
          form.formState.isDirty ? (
            <Badge size="sm" variant="warning">
              {t("clipper.unsavedChangesBadge")}
            </Badge>
          ) : null
        }
        description={t("clipper.optionsAiSectionDesc")}
        title={t("clipper.optionsSectionAi")}
      />

      <InlineCallout
        testId="ai-local-boundary-note"
        title={t("clipper.aiLocalBoundaryTitle")}
        tone="info"
      >
        {t("clipper.aiLocalBoundaryDesc")}
      </InlineCallout>

      <SettingsGroup className="p-4 sm:p-5">
        <form className="flex flex-col gap-3.5" noValidate onSubmit={onSubmit}>
          <Form {...form}>
            <FormField
              control={form.control}
              name="aiEnabled"
              render={({ field }) => (
                <FormItem>
                  <div className="flex flex-col gap-1.5 rounded-md bg-muted/45 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <FormLabel
                        className="flex-1 cursor-pointer text-xs font-medium text-foreground"
                        htmlFor="opt-ai-enabled"
                      >
                        {t("clipper.aiEnabledToggle")}
                      </FormLabel>
                      <FormControl>
                        <Switch
                          checked={field.value}
                          id="opt-ai-enabled"
                          onCheckedChange={(checked) => field.onChange(Boolean(checked))}
                        />
                      </FormControl>
                    </div>
                    <p className="m-0 text-[11px] leading-relaxed text-muted-foreground">
                      {t("clipper.aiToggleScopeNote")}
                    </p>
                  </div>
                </FormItem>
              )}
            />

            <p className="m-0 rounded-md border border-border/70 bg-background/60 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
              {t("clipper.aiOutboundScopeNote")}
            </p>

            <GridDisclosure open={watchedAiEnabled}>
              <div className="flex flex-col gap-3.5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <FormField
                    control={form.control}
                    name="aiKind"
                    render={({ field }) => (
                      <FormItem className="w-full min-w-0">
                        <FormLabel className="text-xs text-muted-foreground" htmlFor="opt-ai-kind">
                          {t("clipper.aiProviderLabel")}
                        </FormLabel>
                        <FormControl>
                          <Select
                            onValueChange={(value) => {
                              if (isAiProviderKind(value)) onProviderChange(value);
                            }}
                            value={field.value}
                          >
                            <SelectTrigger className="w-full min-w-0" id="opt-ai-kind" size="sm">
                              <SelectValue className="min-w-0 truncate">{aiKindLabel}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {AI_PROVIDERS.map((provider) => (
                                <SelectItem key={provider.id} value={provider.id}>
                                  {t(provider.labelKey)}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="aiBaseUrl"
                    render={({ field }) => (
                      <FormItem className="w-full min-w-0 sm:col-span-2">
                        <FormLabel className="text-xs text-muted-foreground" htmlFor="opt-ai-base">
                          {t("clipper.aiBaseUrlLabel")}
                        </FormLabel>
                        <FormControl>
                          <Input {...field} className="w-full" id="opt-ai-base" size="sm" type="url" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="aiModel"
                    render={({ field }) => (
                      <FormItem className="w-full min-w-0">
                        <FormLabel className="text-xs text-muted-foreground" htmlFor="opt-ai-model">
                          {t("clipper.aiModelLabel")}
                        </FormLabel>
                        <FormControl>
                          <Input {...field} className="w-full" id="opt-ai-model" size="sm" type="text" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <FormField
                  control={form.control}
                  name="aiApiKey"
                  render={({ field }) => (
                    <FormItem className="w-full min-w-0">
                      <FormLabel className="text-xs text-muted-foreground" htmlFor="opt-ai-key">
                        {t("clipper.aiApiKeyLabel")}
                      </FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          className="w-full"
                          endAddon={
                            <Button
                              aria-label={t("clipper.toggleSecretVisibility")}
                              className="size-5 rounded-full p-0 text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground sm:size-5"
                              onClick={() => setShowAiKey((v) => !v)}
                              size="icon-xs"
                              type="button"
                              variant="ghost"
                            >
                              {showAiKey ? (
                                <EyeOffIcon className="size-3.5" />
                              ) : (
                                <EyeIcon className="size-3.5" />
                              )}
                            </Button>
                          }
                          id="opt-ai-key"
                          placeholder={t("clipper.aiApiKeyPlaceholder")}
                          size="sm"
                          type={showAiKey ? "text" : "password"}
                        />
                      </FormControl>
                      <FormMessage />
                      {isLocalKeyOptional ? (
                        <p className="m-0 text-[11px] text-muted-foreground">
                          {t("clipper.aiApiKeyOptionalHint")}
                        </p>
                      ) : null}
                    </FormItem>
                  )}
                />
              </div>
            </GridDisclosure>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {watchedAiEnabled ? (
                <Button
                  disabled={testingAi || !canTestAi}
                  onClick={onTestAi}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <PlugIcon className="size-3.5" />
                  <span>{testingAi ? t("clipper.testingConnection") : t("clipper.aiTestBtn")}</span>
                </Button>
              ) : null}
              <Button className="flex-1" size="sm" type="submit">
                <SaveIcon className="size-3.5" />
                <span>{t("clipper.saveSettingsBtn")}</span>
                <KbdChordGroup chord="⌘+S" size="sm" />
              </Button>
            </div>
          </Form>
        </form>
      </SettingsGroup>
    </div>
  );
}
