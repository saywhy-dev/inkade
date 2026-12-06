import { useInkadeTranslation } from "@inkade/i18n";
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  GridDisclosure,
  Input,
  Switch,
  Textarea,
} from "@inkade/ui/primitives";
import type { Control } from "react-hook-form";
import type { TemplateEditorFormValues } from "./template-utils.ts";

export function TemplateBodyFields({
  control,
  watchedAppendToDaily,
}: {
  readonly control: Control<TemplateEditorFormValues>;
  readonly watchedAppendToDaily: boolean;
}) {
  const { t } = useInkadeTranslation();

  return (
    <>
      <FormField
        control={control}
        name="contentTemplate"
        render={({ field }) => (
          <FormItem className="w-full min-w-0">
            <FormLabel className="text-xs text-muted-foreground" htmlFor="tpl-content">
              {t("clipper.templateContentTplLabel")}
            </FormLabel>
            <FormControl>
              <Textarea
                {...field}
                className="min-h-24 w-full font-mono text-xs"
                id="tpl-content"
                size="sm"
              />
            </FormControl>
            <span className="text-[11px] leading-relaxed text-muted-foreground">
              {t("clipper.templateVarCheatsheet")}
            </span>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={control}
        name="propertiesJson"
        render={({ field }) => (
          <FormItem className="w-full min-w-0">
            <FormLabel className="text-xs text-muted-foreground" htmlFor="tpl-props">
              {t("clipper.templatePropsLabel")}
            </FormLabel>
            <FormControl>
              <Textarea
                {...field}
                className="min-h-18 w-full font-mono text-xs"
                id="tpl-props"
                size="sm"
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <FormField
          control={control}
          name="appendToDaily"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center justify-between gap-3 rounded-md bg-muted/45 px-3 py-2">
                <FormLabel
                  className="flex-1 cursor-pointer text-xs font-medium text-foreground"
                  htmlFor="tpl-append-daily"
                >
                  {t("clipper.appendDailyToggle")}
                </FormLabel>
                <FormControl>
                  <Switch
                    checked={field.value}
                    id="tpl-append-daily"
                    onCheckedChange={(checked) => field.onChange(Boolean(checked))}
                  />
                </FormControl>
              </div>
            </FormItem>
          )}
        />
        <FormField
          control={control}
          name="enabled"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center justify-between gap-3 rounded-md bg-muted/45 px-3 py-2">
                <FormLabel
                  className="flex-1 cursor-pointer text-xs font-medium text-foreground"
                  htmlFor="tpl-enabled"
                >
                  {t("clipper.templateEnabledToggle")}
                </FormLabel>
                <FormControl>
                  <Switch
                    checked={field.value}
                    id="tpl-enabled"
                    onCheckedChange={(checked) => field.onChange(Boolean(checked))}
                  />
                </FormControl>
              </div>
            </FormItem>
          )}
        />
      </div>

      <GridDisclosure open={watchedAppendToDaily}>
        <FormField
          control={control}
          name="dailyLineTemplate"
          render={({ field }) => (
            <FormItem className="w-full min-w-0">
              <FormLabel className="text-xs text-muted-foreground" htmlFor="tpl-daily-line">
                {t("clipper.templateDailyTplLabel")}
              </FormLabel>
              <FormControl>
                <Input {...field} className="w-full" id="tpl-daily-line" size="sm" type="text" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </GridDisclosure>
    </>
  );
}
