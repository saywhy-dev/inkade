import { zodResolver } from "@hookform/resolvers/zod";
import {
  DOCUMENT_KINDS,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  type DocumentTemplate,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { LiquidTemplateEditor } from "@inkade/editor/template";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadePropertySchemas, useUpsertPropertySchemaMutation } from "@inkade/client-runtime";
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
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@inkade/ui";
import type React from "react";
import { useEffect, useMemo } from "react";
import { type UseFormReturn, useForm, useWatch } from "react-hook-form";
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

interface TemplateMetadataFieldsProps {
  readonly form: UseFormReturn<TemplateFormValues>;
}

function TemplateMetadataFields({ form }: TemplateMetadataFieldsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const watchedKind = useWatch({ control: form.control, name: "kind" });
  return (
    <>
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
                <Select
                  onValueChange={(val) => {
                    const nextKind = val ?? "article";
                    field.onChange(nextKind);
                    if (nextKind !== DOCUMENT_KINDS.byKey.Outline) {
                      form.setValue("isDefaultDaily", false);
                    }
                  }}
                  value={field.value}
                >
                  <SelectTrigger>
                    <SelectValue>{getDocumentKindLabel(watchedKind, t, "detailed")}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {DOCUMENT_KINDS.values.map((k) => (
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

      {watchedKind === DOCUMENT_KINDS.byKey.Outline ? (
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
      ) : null}
    </>
  );
}

interface TemplateSchemaSectionProps {
  readonly anchorSpaceId: SpaceId | null;
  readonly editingTemplate: DocumentTemplate;
}

const EMPTY_TEMPLATE_SCHEMA_FIELDS: readonly PropertyFieldDefinition[] = [];

function TemplateSchemaSection({
  anchorSpaceId,
  editingTemplate,
}: TemplateSchemaSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const templateSchemaQuery = useInkadePropertySchemas({
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Template,
    scopeId: editingTemplate.id,
  });
  const fields =
    (templateSchemaQuery.data ?? []).find(
      (s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Template && s.scopeId === editingTemplate.id,
    )?.fields ?? EMPTY_TEMPLATE_SCHEMA_FIELDS;
  const upsertTemplateSchemaMutation = useUpsertPropertySchemaMutation({
    onSuccess: () => inkadeNotifier.success(t("schema.savedToast")),
    onError: (err) => inkadeNotifier.error(t("schema.saveFailedToast"), err),
  });
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border/80 bg-muted/20 p-3">
      <div>
        <div className="text-xs font-semibold text-foreground">{t("schema.templateSectionTitle")}</div>
        <p className="text-[11px] text-muted-foreground">{t("schema.templateSectionDesc")}</p>
      </div>
      <SpaceSchemaEditor
        fields={fields}
        onSave={async (nextFields) => {
          await upsertTemplateSchemaMutation.mutateAsync({
            entityType: CORE_ENTITY_TYPES.byKey.Document,
            scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Template,
            scopeId: editingTemplate.id,
            spaceId: anchorSpaceId,
            fields: [...nextFields],
          });
        }}
        saving={upsertTemplateSchemaMutation.isPending}
      />
    </div>
  );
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

  const schema = useMemo(() => createTemplateFormSchema(t), [t]);
  const form = useForm<TemplateFormValues>({
    resolver: zodResolver(schema),
    defaultValues: toTemplateFormValues(null),
  });

  useEffect(() => {
    if (!open) return;
    form.reset(toTemplateFormValues(editingTemplate));
  }, [editingTemplate, form, open]);

  const watchedContent = useWatch({ control: form.control, name: "contentMarkdown" });
  const watchedName = useWatch({ control: form.control, name: "name" });
  const renderedPreview = useMemo(() => {
    const today = new Intl.DateTimeFormat("sv-SE").format(new Date());
    const firstSpace = spaces[0];
    const spaceName = firstSpace ? firstSpace.name : t("settings.templateSampleSpaceFallback");
    const trimmedName = watchedName.trim();
    const docTitle = trimmedName.length > 0 ? trimmedName : t("common.untitled");
    return watchedContent
      .replaceAll("{{date}}", today)
      .replaceAll("{{space}}", spaceName)
      .replaceAll("{{title}}", docTitle);
  }, [spaces, t, watchedContent, watchedName]);

  const handleSubmit = form.handleSubmit((values) =>
    onSubmit({
      name: values.name.trim(),
      kind: values.kind,
      description: values.description.trim(),
      contentMarkdown: values.contentMarkdown,
      isDefaultDaily: values.kind === DOCUMENT_KINDS.byKey.Outline ? values.isDefaultDaily : false,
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
              <TemplateMetadataFields form={form} />

              <FormField
                control={form.control}
                name="contentMarkdown"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("settings.templateContentLabel")}</FormLabel>
                    <FormControl>
                      <LiquidTemplateEditor
                        ariaLabel={t("settings.templateContentLabel")}
                        minHeightClassName="min-h-40"
                        onChange={field.onChange}
                        placeholder={t("settings.templateContentPlaceholder")}
                        preset="document"
                        sampleValues={{
                          space: spaces[0]?.name ?? t("settings.templateSampleSpaceFallback"),
                        }}
                        testId="template-visual-composer"
                        value={field.value}
                      />
                    </FormControl>
                    <p className="text-[11px] text-muted-foreground">
                      {t("settings.templateVariablesHint", { date: "{{date}}", space: "{{space}}", title: "{{title}}" })}
                    </p>
                    {renderedPreview.trim() ? (
                      <div
                        className="mt-2 flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/25 p-2.5"
                        data-testid="template-live-preview"
                      >
                        <span className="text-[11px] font-medium text-muted-foreground">
                          {t("settings.templatesLivePreviewTitle")}
                        </span>
                        <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-foreground">
                          {renderedPreview}
                        </pre>
                      </div>
                    ) : null}
                    <FormMessage />
                  </FormItem>
                )}
              />

              {editingTemplate ? (
                <TemplateSchemaSection anchorSpaceId={null} editingTemplate={editingTemplate} />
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
