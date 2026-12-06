import type { Space } from "@inkade/core";
import { LiquidTemplateEditor } from "@inkade/editor/template";
import { useInkadeTranslation } from "@inkade/i18n";
import { OptionalSelect, StepperNumberInput } from "@inkade/ui/composites";
import { FlaskIcon, SaveIcon, TrashIcon } from "@inkade/ui/icons";
import {
  Button,
  cn,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  HoldConfirmButton,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Separator,
} from "@inkade/ui/primitives";
import { useEffect } from "react";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { TemplateBodyFields } from "./TemplateBodyFields.tsx";
import { TemplateTriggersField } from "./TemplateTriggersField.tsx";
import { getBehaviorLabel, type TemplateEditorFormValues } from "./template-utils.ts";

export interface TemplateEditorFormProps {
  readonly form: UseFormReturn<TemplateEditorFormValues>;
  readonly spaces?: readonly Space[] | undefined;
  readonly testUrl?: string | undefined;
  readonly schemaTypes?: readonly string[] | undefined;
  readonly sampleValues?: Readonly<Record<string, string>> | undefined;
  readonly testerOpen: boolean;
  readonly canDelete: boolean;
  readonly onSubmitSave: () => void;
  readonly onToggleTester: () => void;
  readonly onDeleteSelected: () => void;
}

export function TemplateEditorForm({
  form,
  spaces = [],
  testUrl,
  schemaTypes,
  sampleValues,
  testerOpen,
  canDelete,
  onSubmitSave,
  onToggleTester,
  onDeleteSelected,
}: TemplateEditorFormProps) {
  const { t } = useInkadeTranslation();
  const watchedTriggers = useWatch({ control: form.control, name: "triggers" });
  const watchedBehavior = useWatch({ control: form.control, name: "behavior" });
  const watchedAppendToDaily = useWatch({ control: form.control, name: "appendToDaily" });
  const behaviorLabel = getBehaviorLabel(t, watchedBehavior);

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
      className="flex flex-col gap-3"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmitSave();
      }}
    >
      <Form {...form}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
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
                        value === "create" ||
                        value === "append-existing" ||
                        value === "daily-only"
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

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <FormField
            control={form.control}
            name="description"
            render={({ field }) => (
              <FormItem className="w-full min-w-0 sm:col-span-2">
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

        <TemplateBodyFields
          control={form.control}
          sampleValues={sampleValues}
          watchedAppendToDaily={watchedAppendToDaily}
        />

        <Separator />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button size="sm" type="submit">
              <SaveIcon className="size-3.5" />
              <span>{t("clipper.templateSaveBtn")}</span>
            </Button>
            <Button
              aria-pressed={testerOpen}
              className={cn(
                testerOpen
                  ? "border-foreground/30 bg-foreground/8 text-foreground"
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
          </div>
          {canDelete ? (
            <HoldConfirmButton
              className="h-7 px-2.5 text-xs"
              holdDurationMs={1200}
              onConfirm={onDeleteSelected}
              size="sm"
            >
              <TrashIcon className="size-3.5" />
              <span>{t("clipper.templateDeleteBtn")}</span>
            </HoldConfirmButton>
          ) : null}
        </div>
      </Form>
    </form>
  );
}
