import type { DocumentTemplate, TemplateId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeMutation, useInkadeSpaces, useInkadeTemplates } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  cn,
  ConfirmActionDialog,
  DangerZone,
  DocumentKindIcon,
  OptionalSelect,
  SettingRow,
  SettingsEmptyCard,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { PencilIcon, PlusIcon, SparklesIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";
import {
  TemplateFormDialog,
  type TemplateFormSubmitValues,
} from "./templates/TemplateFormDialog.tsx";

interface TemplatesListGroupProps {
  readonly isPending: boolean;
  readonly templates: readonly DocumentTemplate[];
  readonly settingDefaultPending: boolean;
  readonly onSetDefaultDaily: (tpl: DocumentTemplate) => void;
  readonly onEdit: (tpl: DocumentTemplate) => void;
}

function TemplatesListGroup({
  isPending,
  templates,
  settingDefaultPending,
  onSetDefaultDaily,
  onEdit,
}: TemplatesListGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isPending) return <SettingsGroupSkeleton rows={3} variant="template" />;
  if (templates.length === 0) return <SettingsEmptyCard title={t("settings.noTemplates")} />;

  return (
    <SettingsGroup>
      {templates.map((tpl) => (
        <div
          className="flex flex-wrap items-start justify-between gap-3 px-4 py-3.5 sm:px-5"
          key={tpl.id}
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <DocumentKindIcon kind={tpl.kind} size="sm" />
              <span className="text-sm font-medium text-foreground">{tpl.name}</span>
              <Badge size="sm" variant="outline">
                {tpl.kind}
              </Badge>
              {tpl.kind === "outline" && tpl.isDefaultDaily ? (
                <Badge size="sm" variant="info">
                  <SparklesIcon className="size-3" />
                  {t("settings.defaultDailyBadge")}
                </Badge>
              ) : null}
            </div>
            {tpl.description ? <p className="text-xs text-muted-foreground">{tpl.description}</p> : null}
            {tpl.contentMarkdown ? (
              <pre
                className={cn(
                  "mt-1.5 max-h-20 max-w-full overflow-hidden whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-muted/40 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-muted-foreground",
                  (tpl.contentMarkdown.length > 120 || tpl.contentMarkdown.split("\n").length > 3) &&
                    "[mask-image:linear-gradient(to_bottom,black_70%,transparent)]",
                )}
              >
                {tpl.contentMarkdown}
              </pre>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {tpl.kind === "outline" && !tpl.isDefaultDaily ? (
              <Button loading={settingDefaultPending} onClick={() => onSetDefaultDaily(tpl)} size="xs" variant="ghost">
                {t("settings.setDefaultDaily")}
              </Button>
            ) : null}
            <Button onClick={() => onEdit(tpl)} size="xs" variant="outline">
              <PencilIcon />
              {t("common.edit")}
            </Button>
          </div>
        </div>
      ))}
    </SettingsGroup>
  );
}

function useTemplatesMutations(
  editingTemplate: DocumentTemplate | null,
  onSaved: () => void,
  onDeleted: () => void,
) {
  const { t } = useInkadeTranslation();

  const saveMutation = useInkadeMutation(
    {
      mutationFn: (client, values: TemplateFormSubmitValues) =>
        editingTemplate ? client.templates.update(editingTemplate.id, values) : client.templates.create(values),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.templateChanged(queryClient),
    },
    {
      onSuccess: () => {
        onSaved();
        inkadeNotifier.success(editingTemplate ? t("settings.templateUpdated") : t("settings.templateCreated"));
      },
      onError: (err) => inkadeNotifier.error(t("settings.templateSaveFailed"), err),
    },
  );

  const setDefaultDailyMutation = useInkadeMutation(
    {
      mutationFn: (client, tpl: DocumentTemplate) =>
        client.templates.update(tpl.id, { isDefaultDaily: !tpl.isDefaultDaily }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.templateChanged(queryClient),
    },
    {
      onSuccess: () => inkadeNotifier.success(t("settings.templateUpdated")),
      onError: (err) => inkadeNotifier.error(t("settings.templateSaveFailed"), err),
    },
  );

  const deleteMutation = useInkadeMutation(
    {
      mutationFn: (client, id: TemplateId) => client.templates.delete(id),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.templateChanged(queryClient),
    },
    {
      onSuccess: () => {
        onDeleted();
        inkadeNotifier.success(t("settings.templateDeleted"));
      },
      onError: (err) => inkadeNotifier.error(t("settings.templateDeleteFailed"), err),
    },
  );

  return { saveMutation, setDefaultDailyMutation, deleteMutation };
}

export interface TemplatesSettingsProps {
  /** Rendered inside a merged settings page that already owns the single page header. */
  readonly embedded?: boolean | undefined;
}

function DeleteTemplateRow({
  templates,
  templateOptions,
  highlightedSettingId,
  selectedDeleteId,
  onSelectDeleteId,
  onRequestDelete,
}: {
  readonly templates: readonly DocumentTemplate[];
  readonly templateOptions: readonly { readonly value: TemplateId; readonly label: string }[];
  readonly highlightedSettingId: string | null;
  readonly selectedDeleteId: TemplateId | null;
  readonly onSelectDeleteId: (next: TemplateId | null) => void;
  readonly onRequestDelete: (template: DocumentTemplate) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (templates.length === 0) return null;
  return (
    <DangerZone>
      <SettingRow
        description={t("settings.deleteTemplateDesc")}
        highlighted={highlightedSettingId === "delete-template"}
        settingId="delete-template"
        title={t("settings.deleteTemplateTitle")}
      >
        <div className="flex flex-wrap items-center gap-2">
          <OptionalSelect<TemplateId>
            className="w-52"
            emptyLabel={t("settings.selectTemplateToDelete")}
            onValueChange={onSelectDeleteId}
            options={templateOptions}
            size="sm"
            value={selectedDeleteId}
          />
          <Button
            disabled={selectedDeleteId === null}
            onClick={() => {
              const target = templates.find((item) => item.id === selectedDeleteId) ?? null;
              if (target) onRequestDelete(target);
            }}
            size="sm"
            variant="destructive-outline"
          >
            <TrashIcon />
            {t("common.delete")}
          </Button>
        </div>
      </SettingRow>
    </DangerZone>
  );
}

export function TemplatesSettings({ embedded = false }: TemplatesSettingsProps = {}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const templatesQuery = useInkadeTemplates();
  const spacesQuery = useInkadeSpaces();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<DocumentTemplate | null>(null);
  const [selectedDeleteId, setSelectedDeleteId] = useState<TemplateId | null>(null);
  const [confirmDeleteTarget, setConfirmDeleteTarget] = useState<DocumentTemplate | null>(null);

  const templates = useMemo(() => templatesQuery.data ?? [], [templatesQuery.data]);
  const templateOptions = useMemo(
    () => templates.map((tpl) => ({ value: tpl.id, label: tpl.name })),
    [templates],
  );

  const { saveMutation, setDefaultDailyMutation, deleteMutation } = useTemplatesMutations(
    editingTemplate,
    () => setDialogOpen(false),
    () => {
      setConfirmDeleteTarget(null);
      setSelectedDeleteId(null);
    },
  );

  const createTemplateAction = (
    <Button
      onClick={() => {
        setEditingTemplate(null);
        setDialogOpen(true);
      }}
      size="sm"
    >
      <PlusIcon />
      {t("settings.createTemplate")}
    </Button>
  );

  return (
    <div className="flex flex-col gap-6">
      {embedded ? (
        <div className="flex justify-end">{createTemplateAction}</div>
      ) : (
        <SettingsSectionHeader
          actions={createTemplateAction}
          description={t("settings.templatesDesc")}
          title={t("settings.templatesTitle")}
        />
      )}

      <TemplatesListGroup
        isPending={templatesQuery.isPending}
        onEdit={(tpl) => {
          setEditingTemplate(tpl);
          setDialogOpen(true);
        }}
        onSetDefaultDaily={(tpl) => setDefaultDailyMutation.mutate(tpl)}
        settingDefaultPending={setDefaultDailyMutation.isPending}
        templates={templates}
      />

      <DeleteTemplateRow
        highlightedSettingId={highlightedSettingId}
        onRequestDelete={setConfirmDeleteTarget}
        onSelectDeleteId={setSelectedDeleteId}
        selectedDeleteId={selectedDeleteId}
        templateOptions={templateOptions}
        templates={templates}
      />

      <TemplateFormDialog
        editingTemplate={editingTemplate}
        onOpenChange={setDialogOpen}
        onSubmit={(values) => saveMutation.mutate(values)}
        open={dialogOpen}
        pending={saveMutation.isPending}
        spaces={spacesQuery.data ?? []}
      />

      <ConfirmActionDialog
        confirmLabel={t("common.delete")}
        description={t("settings.deleteTemplateConfirmDesc", { name: confirmDeleteTarget?.name ?? "" })}
        destructive
        onConfirm={() => {
          if (confirmDeleteTarget) deleteMutation.mutate(confirmDeleteTarget.id);
        }}
        onOpenChange={(open) => {
          if (!open) setConfirmDeleteTarget(null);
        }}
        open={Boolean(confirmDeleteTarget)}
        pending={deleteMutation.isPending}
        title={t("settings.deleteTemplateConfirmTitle")}
      />
    </div>
  );
}
