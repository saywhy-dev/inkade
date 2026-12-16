import {
  LiquidTemplateEditor,
  TemplatePropertiesBuilder,
} from "@inkade/editor/template";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  GridDisclosure,
  Switch,
} from "@inkade/ui/primitives";
import type { Control } from "react-hook-form";
import type { TemplateEditorFormValues } from "./template-utils.ts";

export function TemplateBodyFields({
  control,
  watchedAppendToDaily,
  sampleValues,
}: {
  readonly control: Control<TemplateEditorFormValues>;
  readonly watchedAppendToDaily: boolean;
  readonly sampleValues?: Readonly<Record<string, string>> | undefined;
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
              <LiquidTemplateEditor
                ariaLabel={t("clipper.templateContentTplLabel")}
                minHeightClassName="min-h-36"
                onChange={field.onChange}
                preset="clipper"
                sampleValues={sampleValues}
                testId="clipper-template-body-editor"
                value={field.value}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={control}
        name="propertiesJson"
        render={({ field }) => (
          <FormItem className="w-full min-w-0">
            <FormLabel className="text-xs text-muted-foreground">
              {t("clipper.templatePropsLabel")}
            </FormLabel>
            <FormControl>
              <TemplatePropertiesBuilder
                jsonValue={field.value}
                onChangeJson={field.onChange}
                preset="clipper"
                sampleValues={sampleValues}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <FormField
          control={control}
          name="mirrorImages"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center justify-between gap-3 rounded-md bg-muted/45 px-3 py-2">
                <FormLabel
                  className="flex-1 cursor-pointer text-xs font-medium text-foreground"
                  htmlFor="tpl-mirror-images"
                >
                  {t("clipper.templateMirrorImagesLabel")}
                </FormLabel>
                <FormControl>
                  <Switch
                    checked={field.value}
                    id="tpl-mirror-images"
                    onCheckedChange={(checked) => field.onChange(Boolean(checked))}
                  />
                </FormControl>
              </div>
            </FormItem>
          )}
        />
        <FormField
          control={control}
          name="saveHtmlSnapshot"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center justify-between gap-3 rounded-md bg-muted/45 px-3 py-2">
                <FormLabel
                  className="flex-1 cursor-pointer text-xs font-medium text-foreground"
                  htmlFor="tpl-save-snapshot"
                >
                  {t("clipper.templateSaveSnapshotLabel")}
                </FormLabel>
                <FormControl>
                  <Switch
                    checked={field.value}
                    id="tpl-save-snapshot"
                    onCheckedChange={(checked) => field.onChange(Boolean(checked))}
                  />
                </FormControl>
              </div>
            </FormItem>
          )}
        />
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
              <FormLabel className="text-xs text-muted-foreground">
                {t("clipper.templateDailyTplLabel")}
              </FormLabel>
              <FormControl>
                <LiquidTemplateEditor
                  ariaLabel={t("clipper.templateDailyTplLabel")}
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
      </GridDisclosure>
    </>
  );
}
