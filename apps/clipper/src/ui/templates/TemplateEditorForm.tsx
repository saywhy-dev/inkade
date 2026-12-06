import { useInkadeTranslation } from "@inkade/i18n";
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
import { DisketteIcon } from "@solar-icons/react/linear/diskette";
import { FlaskIcon } from "@solar-icons/react/linear/flask";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { TemplateBodyFields } from "./TemplateBodyFields.tsx";
import { TemplateTriggersField } from "./TemplateTriggersField.tsx";
import { getBehaviorLabel, type TemplateEditorFormValues } from "./template-utils.ts";

export interface TemplateEditorFormProps {
  readonly form: UseFormReturn<TemplateEditorFormValues>;
  readonly testerOpen: boolean;
  readonly canDelete: boolean;
  readonly onSubmitSave: () => void;
  readonly onToggleTester: () => void;
  readonly onDeleteSelected: () => void;
}

export function TemplateEditorForm({
  form,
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
                  <Input
                    className="w-full tabular-nums"
                    id="tpl-priority"
                    name={field.name}
                    onBlur={field.onBlur}
                    onChange={(e) => field.onChange(Number(e.target.value) || 0)}
                    ref={field.ref}
                    size="sm"
                    type="number"
                    value={String(field.value)}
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

        <FormField
          control={form.control}
          name="description"
          render={({ field }) => (
            <FormItem className="w-full min-w-0">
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

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="titleTemplate"
            render={({ field }) => (
              <FormItem className="w-full min-w-0">
                <FormLabel className="text-xs text-muted-foreground" htmlFor="tpl-title">
                  {t("clipper.templateTitleTplLabel")}
                </FormLabel>
                <FormControl>
                  <Input {...field} className="w-full" id="tpl-title" size="sm" type="text" />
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
                <FormLabel className="text-xs text-muted-foreground" htmlFor="tpl-tags">
                  {t("clipper.templateTagsTplLabel")}
                </FormLabel>
                <FormControl>
                  <Input {...field} className="w-full" id="tpl-tags" size="sm" type="text" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <TemplateTriggersField
          onChangeTriggers={(next) => form.setValue("triggers", next, { shouldDirty: true })}
          triggers={watchedTriggers}
        />

        <TemplateBodyFields control={form.control} watchedAppendToDaily={watchedAppendToDaily} />

        <Separator />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button size="sm" type="submit">
              <DisketteIcon className="size-3.5" />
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
          <HoldConfirmButton disabled={!canDelete} onConfirm={onDeleteSelected} size="sm">
            <TrashBinMinimalisticIcon className="size-3.5" />
            <span>{t("clipper.templateDeleteBtn")}</span>
          </HoldConfirmButton>
        </div>
      </Form>
    </form>
  );
}
