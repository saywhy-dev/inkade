import type { Space } from "@inkade/core";
import { LiquidTemplateEditor } from "@inkade/editor/template";
import { useInkadeTranslation } from "@inkade/i18n";
import { OptionalSelect, StepperNumberInput } from "@inkade/ui/composites";
import {
  FlaskIcon,
  resolveSiteBrandsFromTriggers,
  SaveIcon,
  SiteBrandMosaic,
  TrashIcon,
} from "@inkade/ui/icons";
import {
  Badge,
  Button,
  Card,
  cn,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  HoldConfirmButton,
  Input,
  Kbd,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui/primitives";
import type React from "react";
import { useEffect, useMemo } from "react";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { TemplateBodyFields } from "./TemplateBodyFields.tsx";
import { TemplateTriggersField } from "./TemplateTriggersField.tsx";
import { BUILTIN_TEMPLATE_IDS } from "./template-blueprints.ts";
import { getBehaviorLabel, type TemplateEditorFormValues } from "./template-utils.ts";
import { CLIPPER_TEMPLATE_BEHAVIORS } from "@inkade/core";

export interface TemplateEditorFormProps {
  readonly templateId: string;
  readonly isDirty: boolean;
  readonly form: UseFormReturn<TemplateEditorFormValues>;
  readonly spaces?: readonly Space[] | undefined;
  readonly testUrl?: string | undefined;
  readonly schemaTypes?: readonly string[] | undefined;
  readonly sampleValues?: Readonly<Record<string, string>> | undefined;
  readonly testerOpen: boolean;
  readonly testerSlot?: React.ReactNode | undefined;
  readonly canDelete: boolean;
  readonly onSubmitSave: () => void;
  readonly onToggleTester: () => void;
  readonly onDeleteSelected: () => void;
}

export function TemplateEditorForm({
  templateId,
  isDirty,
  form,
  spaces = [],
  testUrl,
  schemaTypes,
  sampleValues,
  testerOpen,
  testerSlot,
  canDelete,
  onSubmitSave,
  onToggleTester,
  onDeleteSelected,
}: TemplateEditorFormProps) {
  const { t } = useInkadeTranslation();
  const watchedName = useWatch({ control: form.control, name: "name" });
  const watchedTriggers = useWatch({ control: form.control, name: "triggers" });
  const watchedBehavior = useWatch({ control: form.control, name: "behavior" });
  const watchedAppendToDaily = useWatch({ control: form.control, name: "appendToDaily" });
  const behaviorLabel = getBehaviorLabel(t, watchedBehavior);
  const inferredBrands = useMemo(
    () => resolveSiteBrandsFromTriggers(watchedTriggers ?? [], 4),
    [watchedTriggers],
  );
  const isBuiltin = BUILTIN_TEMPLATE_IDS.has(templateId);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        onSubmitSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onSubmitSave]);

  const spaceOptions = spaces.map((s) => ({ value: s.id, label: s.name }));

  return (
    <form
      className="flex flex-col gap-3.5"
      data-testid="template-studio-editor"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmitSave();
      }}
    >
      <Form {...form}>
        {/* Sticky Identity & Action Header — outer opaque top apron prevents scrolled content peeking through the 16px top offset */}
        <div className="sticky top-0 z-20 -mt-4 bg-background/95 pt-4 pb-1 backdrop-blur-xs">
          <Card className="gap-3 rounded-xl border border-border bg-card/95 p-3.5 backdrop-blur-md">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <SiteBrandMosaic
                brands={inferredBrands}
                fallbackLabel={t("clipper.templateFallbackBadge")}
                size="md"
              />
              <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex items-center gap-1.5">
                  <h3 className="m-0 truncate text-[14px] font-semibold tracking-tight text-foreground">
                    {watchedName?.trim() || t("clipper.templateNewBtn")}
                  </h3>
                  <Badge className="shrink-0 text-[10px]" size="sm" variant="secondary">
                    {isBuiltin
                      ? t("clipper.templateBuiltinBadge")
                      : t("clipper.templateCustomBadge")}
                  </Badge>
                  {isDirty ? (
                    <Badge className="shrink-0 text-[10px]" size="sm" variant="warning">
                      {t("clipper.unsavedChangesBadge")}
                    </Badge>
                  ) : null}
                </div>
                <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                  {templateId}
                </span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                aria-pressed={testerOpen}
                className={cn(
                  testerOpen
                    ? "border-primary/40 bg-primary/10 text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={onToggleTester}
                size="sm"
                type="button"
                variant="outline"
              >
                <FlaskIcon className="size-3.5" />
                <span>{t("clipper.templateTesterToggleBtn")}</span>
              </Button>
              <Button size="sm" type="submit">
                <SaveIcon className="size-3.5" />
                <span>{t("clipper.templateSaveBtn")}</span>
                <Kbd className="ml-0.5 border-primary-foreground/25 bg-primary-foreground/15 text-[10px] text-primary-foreground">
                  ⌘S
                </Kbd>
              </Button>
            </div>
          </div>
          </Card>
        </div>

        {testerSlot}

        {/* Card Group 1: Identity & Auto-Match Triggers */}
        <Card className="gap-3.5 rounded-xl border border-border bg-card p-4">
          <h4 className="m-0 text-xs font-semibold tracking-tight text-foreground">
            {t("clipper.templateGroupIdentityTitle")}
          </h4>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem className="w-full min-w-0 sm:col-span-2">
                  <FormLabel className="text-xs text-muted-foreground" htmlFor="tpl-name">
                    {t("clipper.templateNameLabel")}
                  </FormLabel>
                  <FormControl>
                    <Input {...field} className="w-full" id="tpl-name" size="sm" type="text" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="priority"
              render={({ field }) => (
                <FormItem className="w-full min-w-0">
                  <FormLabel className="text-xs text-muted-foreground" htmlFor="tpl-priority">
                    {t("clipper.templatePriorityLabel")}
                  </FormLabel>
                  <FormControl>
                    <StepperNumberInput
                      ariaLabel={t("clipper.templatePriorityLabel")}
                      className="w-full"
                      id="tpl-priority"
                      max={999}
                      min={-999}
                      onChange={(next) => field.onChange(next)}
                      value={Number.isFinite(field.value) ? field.value : 0}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="behavior"
              render={({ field }) => (
                <FormItem className="w-full min-w-0">
                  <FormLabel className="text-xs text-muted-foreground" htmlFor="tpl-behavior">
                    {t("clipper.templateBehaviorLabel")}
                  </FormLabel>
                  <FormControl>
                    <Select
                      onValueChange={(value) => {
                        if (
                          value === CLIPPER_TEMPLATE_BEHAVIORS.byKey.Create ||
                          value === CLIPPER_TEMPLATE_BEHAVIORS.byKey.AppendExisting ||
                          value === CLIPPER_TEMPLATE_BEHAVIORS.byKey.DailyOnly
                        ) {
                          field.onChange(value);
                        }
                      }}
                      value={field.value}
                    >
                      <SelectTrigger className="w-full min-w-0" id="tpl-behavior" size="sm">
                        <SelectValue className="min-w-0 truncate">{behaviorLabel}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="create">
                          {t("clipper.templateBehaviorCreate")}
                        </SelectItem>
                        <SelectItem value="append-existing">
                          {t("clipper.templateBehaviorAppendExisting")}
                        </SelectItem>
                        <SelectItem value="daily-only">
                          {t("clipper.templateBehaviorDailyOnly")}
                        </SelectItem>
                      </SelectPopup>
                    </Select>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <FormField
              control={form.control}
              name="description"
              render={({ field }) => (
                <FormItem className="w-full min-w-0 lg:col-span-2">
                  <FormLabel className="text-xs text-muted-foreground" htmlFor="tpl-desc">
                    {t("clipper.templateDescLabel")}
                  </FormLabel>
                  <FormControl>
                    <Input {...field} className="w-full" id="tpl-desc" size="sm" type="text" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="targetSpaceId"
              render={({ field }) => (
                <FormItem className="w-full min-w-0">
                  <FormLabel className="text-xs text-muted-foreground">
                    {t("clipper.templateTargetSpaceLabel")}
                  </FormLabel>
                  <FormControl>
                    <OptionalSelect
                      emptyLabel={t("clipper.templateTargetSpaceDefault")}
                      onValueChange={(next) => field.onChange(next ?? "")}
                      options={spaceOptions}
                      size="sm"
                      value={field.value || null}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="titleTemplate"
              render={({ field }) => (
                <FormItem className="w-full min-w-0">
                  <FormLabel className="text-xs text-muted-foreground">
                    {t("clipper.templateTitleTplLabel")}
                  </FormLabel>
                  <FormControl>
                    <LiquidTemplateEditor
                      ariaLabel={t("clipper.templateTitleTplLabel")}
                      onChange={field.onChange}
                      preset="clipper"
                      sampleValues={sampleValues}
                      showModeToggle={false}
                      showToolbar={false}
                      singleLine
                      value={field.value}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="tagsTemplate"
              render={({ field }) => (
                <FormItem className="w-full min-w-0">
                  <FormLabel className="text-xs text-muted-foreground">
                    {t("clipper.templateTagsTplLabel")}
                  </FormLabel>
                  <FormControl>
                    <LiquidTemplateEditor
                      ariaLabel={t("clipper.templateTagsTplLabel")}
                      onChange={field.onChange}
                      preset="clipper"
                      sampleValues={sampleValues}
                      showModeToggle={false}
                      showToolbar={false}
                      singleLine
                      value={field.value}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          <TemplateTriggersField
            onChangeTriggers={(next) => form.setValue("triggers", next, { shouldDirty: true })}
            schemaTypes={schemaTypes}
            testUrl={testUrl}
            triggers={watchedTriggers}
          />
        </Card>

        {/* Card Group 2 & 3: Semantic Body, Properties, Assets & Daily Link */}
        <Card className="gap-3.5 rounded-xl border border-border bg-card p-4">
          <h4 className="m-0 text-xs font-semibold tracking-tight text-foreground">
            {t("clipper.templateGroupBodyTitle")}
          </h4>

          <TemplateBodyFields
            control={form.control}
            sampleValues={sampleValues}
            watchedAppendToDaily={watchedAppendToDaily}
          />

          {canDelete ? (
            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-3">
              <span className="text-[11.5px] font-medium text-muted-foreground">
                {t("clipper.templateGroupAssetsTitle")}
              </span>
              <HoldConfirmButton
                className="h-7 px-2.5 text-xs"
                holdDurationMs={1200}
                onConfirm={onDeleteSelected}
                size="sm"
              >
                <TrashIcon className="size-3.5" />
                <span>{t("clipper.templateDeleteBtn")}</span>
              </HoldConfirmButton>
            </div>
          ) : null}
        </Card>
      </Form>
    </form>
  );
}
