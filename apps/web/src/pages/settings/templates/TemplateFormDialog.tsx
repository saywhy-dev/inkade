import { zodResolver } from "@hookform/resolvers/zod";
import { DOCUMENT_KINDS, type DocumentTemplate, type Space } from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaceSchema, useUpsertSpaceSchemaMutation } from "@inkade/sdk/react";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from "@inkade/ui";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { getDocumentKindLabel } from "../../../features/shell/document-kind-ui-registry.ts";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";
import { SpaceSchemaEditor } from "../../../features/shell/SpaceSchemaEditor.tsx";
import {
  createTemplateFormSchema,
  type TemplateFormSubmitValues,
  type TemplateFormValues,
  toTemplateFormValues,
} from "./template-form-schema.ts";

export type { TemplateFormSubmitValues } from "./template-form-schema.ts";

export interface TemplateFormDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingTemplate: DocumentTemplate | null;
  readonly spaces: readonly Space[];
  readonly pending: boolean;
  readonly onSubmit: (values: TemplateFormSubmitValues) => void;
}

export function TemplateFormDialog({
  open,
  onOpenChange,
  editingTemplate,
  spaces,
  pending,
  onSubmit,
}: TemplateFormDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [contentEditorMode, setContentEditorMode] = useState<"visual" | "source">("visual");
  const anchorSpaceId = spaces[0]?.id;
  const templateSchemaQuery = useInkadeSpaceSchema(
    editingTemplate ? anchorSpaceId : undefined,
    editingTemplate?.id,
  );
  const upsertTemplateSchemaMutation = useUpsertSpaceSchemaMutation({
    onSuccess: () => inkadeNotifier.success(t("schema.savedToast")),
    onError: (err) => inkadeNotifier.error(t("schema.saveFailedToast"), err),
  });

  const schema = useMemo(() => createTemplateFormSchema(t), [t]);
  const form = useForm<TemplateFormValues>({
    resolver: zodResolver(schema),
    defaultValues: toTemplateFormValues(null),
  });

  useEffect(() => {
    if (!open) return;
    setContentEditorMode("visual");
    form.reset(toTemplateFormValues(editingTemplate));
  }, [editingTemplate, form, open]);

  const watchedKind = useWatch({ control: form.control, name: "kind" });
  const handleSubmit = form.handleSubmit((values) =>
    onSubmit({
      name: values.name.trim(),
      kind: values.kind,
      description: values.description.trim(),
      contentMarkdown: values.contentMarkdown,
      isDefaultDaily: values.isDefaultDaily,
    }),
  );

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {editingTemplate ? t("settings.editTemplateTitle") : t("settings.createTemplateTitle")}
          </DialogTitle>
          <DialogDescription>{t("settings.templateDialogDesc")}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={(e) => void handleSubmit(e)}>
          <Form {...form}>
            <DialogPanel className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>{t("settings.templateNameLabel")}</FormLabel>
                      <FormControl>
                        <Input {...field} autoFocus placeholder={t("settings.templateNamePlaceholder")} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="kind"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("settings.templateKindLabel")}</FormLabel>
                      <FormControl>
                        <Select onValueChange={(val) => field.onChange(val ?? "article")} value={field.value}>
                          <SelectTrigger>
                            <SelectValue>{getDocumentKindLabel(watchedKind, t, "detailed")}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {DOCUMENT_KINDS.map((k) => (
                              <SelectItem key={k} value={k}>
                                {getDocumentKindLabel(k, t, "detailed")}
                              </SelectItem>
                            ))}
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
                  <FormItem>
                    <FormLabel>{t("settings.templateDescLabel")}</FormLabel>
                    <FormControl>
                      <Input {...field} placeholder={t("settings.templateDescPlaceholder")} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="isDefaultDaily"
                render={({ field }) => (
                  <FormItem>
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/30 px-3.5 py-2.5">
                      <div className="space-y-0.5">
                        <div className="text-xs font-medium text-foreground">{t("settings.templateIsDefaultDailyLabel")}</div>
                        <div className="text-[11px] text-muted-foreground">{t("settings.templateIsDefaultDailyDesc")}</div>
                      </div>
                      <FormControl>
                        <Switch aria-label={t("settings.templateIsDefaultDailyLabel")} checked={field.value} onCheckedChange={field.onChange} />
                      </FormControl>
                    </div>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="contentMarkdown"
                render={({ field }) => (
                  <FormItem>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <FormLabel>{t("settings.templateContentLabel")}</FormLabel>
                      <SegmentedControl size="sm">
                        <SegmentedControlItem onClick={() => setContentEditorMode("visual")} pressed={contentEditorMode === "visual"}>
                          {t("settings.templateEditorVisual")}
                        </SegmentedControlItem>
                        <SegmentedControlItem onClick={() => setContentEditorMode("source")} pressed={contentEditorMode === "source"}>
                          {t("settings.templateEditorSource")}
                        </SegmentedControlItem>
                      </SegmentedControl>
                    </div>
                    <FormControl>
                      {contentEditorMode === "source" ? (
                        <Textarea {...field} className="min-h-40 font-mono text-xs" placeholder={t("settings.templateContentPlaceholder")} />
                      ) : (
                        <RichMarkdownComposer
                          ariaLabel={t("settings.templateContentLabel")}
                          minRows={6}
                          onChange={field.onChange}
                          placeholder={t("settings.templateContentPlaceholder")}
                          preserveTemplateMustaches
                          preset="composer"
                          spaces={spaces}
                          testId="template-visual-composer"
                          value={field.value}
                        />
                      )}
                    </FormControl>
                    <p className="text-[11px] text-muted-foreground">
                      {t("settings.templateVariablesHint", { date: "{{date}}", space: "{{space}}", title: "{{title}}" })}
                    </p>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {editingTemplate && anchorSpaceId ? (
                <div className="flex flex-col gap-2 rounded-xl border border-border/80 bg-muted/20 p-3">
                  <div>
                    <div className="text-xs font-semibold text-foreground">{t("schema.templateSectionTitle")}</div>
                    <p className="text-[11px] text-muted-foreground">{t("schema.templateSectionDesc")}</p>
                  </div>
                  <SpaceSchemaEditor
                    fields={templateSchemaQuery.data?.fields ?? []}
                    onSave={async (fields) => {
                      await upsertTemplateSchemaMutation.mutateAsync({
                        spaceId: anchorSpaceId,
                        input: { templateId: editingTemplate.id, fields: [...fields] },
                      });
                    }}
                    saving={upsertTemplateSchemaMutation.isPending}
                  />
                </div>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)} type="button" variant="outline">
                {t("common.cancel")}
              </Button>
              <Button loading={pending} type="submit">
                {t("common.save")}
              </Button>
            </DialogFooter>
          </Form>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
