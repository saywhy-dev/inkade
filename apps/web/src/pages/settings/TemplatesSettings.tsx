import type { DocumentTemplate, TemplateId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeSpaces, useInkadeTemplates } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  DangerZone,
  DocumentKindIcon,
  OptionalSelect,
  SettingRow,
  SettingsEmptyCard,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { Pen2Icon } from "@solar-icons/react/linear/pen-2";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getInkadeClient } from "../../lib/api.ts";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";
import {
  TemplateFormDialog,
  type TemplateFormSubmitValues,
} from "./templates/TemplateFormDialog.tsx";

export function TemplatesSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const queryClient = useQueryClient();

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

  const saveMutation = useMutation({
    mutationFn: async (values: TemplateFormSubmitValues) => {
      const client = getInkadeClient();
      if (editingTemplate) {
        return client.templates.update(editingTemplate.id, values);
      }
      return client.templates.create(values);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "templates"] });
      setDialogOpen(false);
      inkadeNotifier.success(
        editingTemplate ? t("settings.templateUpdated") : t("settings.templateCreated"),
      );
    },
    onError: (err) => inkadeNotifier.error(t("settings.templateSaveFailed"), err),
  });

  const setDefaultDailyMutation = useMutation({
    mutationFn: (tpl: DocumentTemplate) =>
      getInkadeClient().templates.update(tpl.id, { isDefaultDaily: !tpl.isDefaultDaily }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "templates"] });
      inkadeNotifier.success(t("settings.templateUpdated"));
    },
    onError: (err) => inkadeNotifier.error(t("settings.templateSaveFailed"), err),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: TemplateId) => getInkadeClient().templates.delete(id),
    onSuccess: () => {
      setConfirmDeleteTarget(null);
      setSelectedDeleteId(null);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "templates"] });
      inkadeNotifier.success(t("settings.templateDeleted"));
    },
    onError: (err) => inkadeNotifier.error(t("settings.templateDeleteFailed"), err),
  });

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        actions={
          <Button
            onClick={() => {
              setEditingTemplate(null);
              setDialogOpen(true);
            }}
            size="sm"
          >
            <AddIcon />
            {t("settings.createTemplate")}
          </Button>
        }
        description={t("settings.templatesDesc")}
        title={t("settings.templatesTitle")}
      />

      {templatesQuery.isPending ? (
        <SettingsGroupSkeleton rows={3} variant="template" />
      ) : templates.length === 0 ? (
        <SettingsEmptyCard title={t("settings.noTemplates")} />
      ) : (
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
                  <Badge size="sm" variant="outline">{tpl.kind}</Badge>
                  {tpl.isDefaultDaily ? (
                    <Badge size="sm" variant="info">
                      <SparklesIcon className="size-3" />
                      {t("settings.defaultDailyBadge")}
                    </Badge>
                  ) : null}
                </div>
                {tpl.description ? (
                  <p className="text-xs text-muted-foreground">{tpl.description}</p>
                ) : null}
                {tpl.contentMarkdown ? (
                  <pre className="mt-1.5 line-clamp-2 max-w-full overflow-hidden rounded-lg border border-border/60 bg-muted/40 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                    {tpl.contentMarkdown}
                  </pre>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {!tpl.isDefaultDaily ? (
                  <Button
                    loading={setDefaultDailyMutation.isPending}
                    onClick={() => setDefaultDailyMutation.mutate(tpl)}
                    size="xs"
                    variant="ghost"
                  >
                    {t("settings.setDefaultDaily")}
                  </Button>
                ) : null}
                <Button
                  onClick={() => {
                    setEditingTemplate(tpl);
                    setDialogOpen(true);
                  }}
                  size="xs"
                  variant="outline"
                >
                  <Pen2Icon />
                  {t("common.edit")}
                </Button>
              </div>
            </div>
          ))}
        </SettingsGroup>
      )}

      {templates.length > 0 ? (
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
                onValueChange={setSelectedDeleteId}
                options={templateOptions}
                size="sm"
                value={selectedDeleteId}
              />
              <Button
                disabled={selectedDeleteId === null}
                onClick={() => {
                  const target = templates.find((item) => item.id === selectedDeleteId) ?? null;
                  if (target) setConfirmDeleteTarget(target);
                }}
                size="sm"
                variant="destructive-outline"
              >
                <TrashBinMinimalisticIcon />
                {t("common.delete")}
              </Button>
            </div>
          </SettingRow>
        </DangerZone>
      ) : null}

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
        description={t("settings.deleteTemplateConfirmDesc", {
          name: confirmDeleteTarget?.name ?? "",
        })}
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
