import type { DocumentTemplate, TemplateId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeMutation,
  useInkadeSpaces,
  useInkadeTemplates,
  useSessionCapabilities,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  DocumentKindIcon,
  InlineCallout,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import {
  CodeFileIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { getDocumentKindLabel } from "../../features/shell/document-kind-ui-registry.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useHighlightedSettingId, useSettingsSearchRegistry } from "./settings-search-context.tsx";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "./SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";
import {
  TemplateFormDialog,
  type TemplateFormSubmitValues,
} from "./templates/TemplateFormDialog.tsx";
import { DOCUMENT_KINDS } from "@inkade/core";

function summarizeTemplateBody(markdown: string): string | undefined {
  const firstLine = markdown
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine;
}

interface TemplatesListGroupProps {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly error?: unknown;
  readonly onRetry: () => void;
  readonly canManage: boolean;
  readonly templates: readonly DocumentTemplate[];
  readonly settingDefaultPending: boolean;
  readonly headerAction?: React.ReactNode | undefined;
  readonly groupDescription?: string | undefined;
  readonly highlighted: boolean;
  readonly onSetDefaultDaily: (tpl: DocumentTemplate) => void;
  readonly onEdit: (tpl: DocumentTemplate) => void;
  readonly onRequestDelete: (tpl: DocumentTemplate) => void;
}

function TemplatesListGroup({
  isPending,
  isError,
  error,
  onRetry,
  canManage,
  templates,
  settingDefaultPending,
  headerAction,
  groupDescription,
  highlighted,
  onSetDefaultDaily,
  onEdit,
  onRequestDelete,
}: TemplatesListGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const registry = useSettingsSearchRegistry();
  if (isPending) {
    return (
      <div
        data-setting-id="delete-template"
        ref={(el) => registry?.registerSettingAnchor("delete-template", el)}
      >
        <SettingsGroupSkeleton rows={3} showGroupHeader variant="template" />
      </div>
    );
  }

  return (
    <div
      data-setting-id="delete-template"
      ref={(el) => registry?.registerSettingAnchor("delete-template", el)}
    >
      <SettingsGroup
        action={canManage ? headerAction : undefined}
        description={groupDescription}
        title={t("settings.templatesGroupTitle")}
      >
        {!canManage && !isError ? (
          <SettingsReadOnlyNotice
            message={t("settings.panelAdminRequiredHint")}
            testId="templates-panel-readonly-hint"
          />
        ) : null}
        <SettingsPanelStateShell
          emptyIcon={<CodeFileIcon className="size-4 shrink-0 text-muted-foreground/70" />}
          emptyLabel={t("settings.noTemplates")}
          emptyTestId="templates-panel-empty"
          error={error}
          errorTestId="templates-panel-error"
          isEmpty={templates.length === 0}
          isError={isError}
          isPending={false}
          onRetry={onRetry}
        >
          {templates.map((tpl, index) => {
            const summary = tpl.description?.trim() || summarizeTemplateBody(tpl.contentMarkdown);
            return (
              <SettingRow
                badge={
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge size="sm" variant="outline">
                      {getDocumentKindLabel(tpl.kind, t)}
                    </Badge>
                    {tpl.kind === DOCUMENT_KINDS.byKey.Outline && tpl.isDefaultDaily ? (
                      <Badge size="sm" variant="info">
                        <SparklesIcon className="size-3" />
                        {t("settings.defaultDailyBadge")}
                      </Badge>
                    ) : null}
                  </div>
                }
                description={
                  summary ? <span className="line-clamp-1 font-mono text-xs">{summary}</span> : undefined
                }
                highlighted={highlighted && index === 0}
                key={tpl.id}
                title={
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <DocumentKindIcon className="shrink-0" kind={tpl.kind} size="sm" />
                    <span className="truncate">{tpl.name}</span>
                  </span>
                }
              >
                {canManage ? (
                  <div className="flex shrink-0 items-center gap-1">
                    {tpl.kind === DOCUMENT_KINDS.byKey.Outline ? (
                      <Button
                        disabled={settingDefaultPending}
                        onClick={() => onSetDefaultDaily(tpl)}
                        size="xs"
                        variant={tpl.isDefaultDaily ? "secondary" : "ghost"}
                      >
                        <SparklesIcon className="size-3" />
                        <span>
                          {tpl.isDefaultDaily
                            ? t("settings.templatesUnsetDefaultShort")
                            : t("settings.templatesSetDefaultShort")}
                        </span>
                      </Button>
                    ) : null}
                    <Button onClick={() => onEdit(tpl)} size="xs" variant="outline">
                      <PencilIcon />
                      <span>{t("common.edit")}</span>
                    </Button>
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            aria-label={t("common.moreActions")}
                            size="icon-xs"
                            title={t("common.moreActions")}
                            variant="ghost"
                          />
                        }
                      >
                        <MoreHorizontalIcon />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        {tpl.kind === DOCUMENT_KINDS.byKey.Outline ? (
                          <>
                            <MenuItem
                              disabled={settingDefaultPending}
                              onClick={() => onSetDefaultDaily(tpl)}
                            >
                              <SparklesIcon />
                              <span>{t("settings.setDefaultDaily")}</span>
                            </MenuItem>
                            <MenuSeparator />
                          </>
                        ) : null}
                        <MenuItem onClick={() => onRequestDelete(tpl)} variant="destructive">
                          <TrashIcon />
                          <span>{t("common.delete")}</span>
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  </div>
                ) : null}
              </SettingRow>
            );
          })}
        </SettingsPanelStateShell>
      </SettingsGroup>
    </div>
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

function TemplatesSectionBody({
  showPageHeader,
}: {
  readonly showPageHeader: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const capabilities = useSessionCapabilities();
  const canManageTemplates = capabilities.isUnrestrictedAdmin;
  const highlightedSettingId = useHighlightedSettingId();
  const templatesQuery = useInkadeTemplates();
  const spacesQuery = useInkadeSpaces();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<DocumentTemplate | null>(null);
  const [confirmDeleteTarget, setConfirmDeleteTarget] = useState<DocumentTemplate | null>(null);

  const templates = useMemo(() => templatesQuery.data ?? [], [templatesQuery.data]);

  const { saveMutation, setDefaultDailyMutation, deleteMutation } = useTemplatesMutations(
    editingTemplate,
    () => setDialogOpen(false),
    () => setConfirmDeleteTarget(null),
  );

  const createTemplateAction = canManageTemplates ? (
    <Button
      onClick={() => {
        setEditingTemplate(null);
        setDialogOpen(true);
      }}
      size="sm"
      variant="default"
    >
      <PlusIcon />
      <span>{t("settings.createTemplate")}</span>
    </Button>
  ) : undefined;

  return (
    <div className="flex flex-col gap-6">
      {showPageHeader ? (
        <SettingsSectionHeader
          actions={createTemplateAction}
          description={t("settings.templatesDesc")}
          title={t("settings.templatesTitle")}
        />
      ) : null}

      <InlineCallout testId="templates-kind-distinction-note" tone="info">
        {t("settings.templatesKindDistinctionNote")}
      </InlineCallout>

      <TemplatesListGroup
        canManage={canManageTemplates}
        error={templatesQuery.error}
        groupDescription={showPageHeader ? undefined : t("settings.templatesDesc")}
        headerAction={showPageHeader ? undefined : createTemplateAction}
        highlighted={highlightedSettingId === "delete-template"}
        isError={templatesQuery.isError}
        isPending={templatesQuery.isPending}
        onEdit={(tpl) => {
          setEditingTemplate(tpl);
          setDialogOpen(true);
        }}
        onRequestDelete={setConfirmDeleteTarget}
        onRetry={() => {
          void templatesQuery.refetch();
        }}
        onSetDefaultDaily={(tpl) => setDefaultDailyMutation.mutate(tpl)}
        settingDefaultPending={setDefaultDailyMutation.isPending}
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

/** Section component for merged settings pages; owns no standalone page header. */
export function TemplatesGroupSection(): React.ReactElement {
  return <TemplatesSectionBody showPageHeader={false} />;
}

export interface TemplatesSettingsProps {
  /** @deprecated Prefer rendering `<TemplatesGroupSection />` directly inside merged pages. */
  readonly embedded?: boolean | undefined;
}

export function TemplatesSettings({ embedded = false }: TemplatesSettingsProps = {}): React.ReactElement {
  return <TemplatesSectionBody showPageHeader={!embedded} />;
}
