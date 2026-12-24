import {
  asDocumentId,
  CORE_ENTITY_TYPES,
  ENTITY_LINK_RELATION_KINDS,
  PROPERTY_FIELD_TYPES,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type EntityLinkRecord,
  type EntityLinkRelationKind,
  type EntityPropertySchema,
  type PropertyFieldDefinition,
  type Space,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCreateEntityLinkMutation,
  useDeleteEntityLinkMutation,
  useInkadeEntityLinks,
  useInkadePropertySchemas,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  Checkbox,
  ConfirmActionDialog,
  DatePicker,
  Input,
  OptionalSelect,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import { Link2Icon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { DocumentPicker } from "../../shell/pickers/DocumentPicker.tsx";

function resolveLinkRelationLabel(
  relationKind: EntityLinkRelationKind,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (relationKind === ENTITY_LINK_RELATION_KINDS.byKey.Blocks) return t("tasks.linksRelationBlocks");
  if (relationKind === ENTITY_LINK_RELATION_KINDS.byKey.DerivedFrom) return t("tasks.linksRelationDerivedFrom");
  return t("tasks.linksRelationRelatesTo");
}

function mergeTaskSchemaFields(
  schemas: readonly EntityPropertySchema[],
  task: TaskRecord,
): readonly PropertyFieldDefinition[] {
  const rank = (s: EntityPropertySchema): number => {
    if (s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace) return 0;
    if (s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && s.scopeId === task.spaceId) return 1;
    if (s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project && task.projectId && s.scopeId === task.projectId) return 2;
    return -1;
  };
  const byKey = new Map<string, PropertyFieldDefinition>();
  for (const s of schemas.filter((sc) => sc.entityType === CORE_ENTITY_TYPES.byKey.Task && rank(sc) >= 0).sort((a, b) => rank(a) - rank(b))) {
    for (const f of s.fields) byKey.set(f.key, f);
  }
  return [...byKey.values()];
}

function TaskPropertyEditor({
  field,
  value,
  readonly,
  onChange,
}: {
  readonly field: PropertyFieldDefinition;
  readonly value: unknown;
  readonly readonly: boolean;
  readonly onChange: (nextVal: unknown) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (field.type === PROPERTY_FIELD_TYPES.byKey.Checkbox) {
    return (
      <label className="flex items-center gap-2 text-xs text-foreground">
        <Checkbox checked={Boolean(value)} disabled={readonly} onCheckedChange={(c) => onChange(Boolean(c))} />
        <span>{Boolean(value) ? t("schema.checkboxEnabled") : t("schema.checkboxDisabled")}</span>
      </label>
    );
  }
  if (field.type === PROPERTY_FIELD_TYPES.byKey.Select) {
    return <OptionalSelect disabled={readonly} emptyLabel={t("common.clear")} onValueChange={(next) => onChange(next)} options={field.options.map((o) => ({ value: o.value, label: o.label }))} placeholder={t("schema.selectOptionPlaceholder")} size="sm" value={typeof value === "string" ? value : null} />;
  }
  if (field.type === PROPERTY_FIELD_TYPES.byKey.Date) {
    return <DatePicker ariaLabel={field.label} disabled={readonly} onChange={(next) => onChange(next || null)} size="sm" value={typeof value === "string" ? value : ""} />;
  }
  if (field.type === PROPERTY_FIELD_TYPES.byKey.Number) {
    return <Input disabled={readonly} onChange={(e) => { const raw = e.target.value.trim(); onChange(raw === "" ? null : Number(raw)); }} size="sm" type="number" value={typeof value === "number" ? String(value) : ""} />;
  }
  return <Input disabled={readonly} onChange={(e) => onChange(e.target.value || null)} placeholder={t("document.propertyValueEmptyPlaceholder")} size="sm" type={field.type === PROPERTY_FIELD_TYPES.byKey.Url ? "url" : "text"} value={typeof value === "string" ? value : ""} />;
}

function TaskLinksSubSection({
  task,
  links,
  docById,
  workspaceDocs,
  spaces,
  readonly,
  onOpenDocument,
}: {
  readonly task: TaskRecord;
  readonly links: readonly EntityLinkRecord[];
  readonly docById: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
  readonly readonly: boolean;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [selectedDocId, setSelectedDocId] = useState<DocumentId | null>(null);
  const [relationKind, setRelationKind] = useState<EntityLinkRelationKind>("relates_to");
  const [pendingDeleteLink, setPendingDeleteLink] = useState<{
    readonly id: EntityLinkRecord["id"];
    readonly label: string;
    readonly targetDocumentId: DocumentId | null;
  } | null>(null);
  const createLink = useCreateEntityLinkMutation({ onSuccess: () => { inkadeNotifier.success(t("tasks.linksAddedToast")); setSelectedDocId(null); }, onError: (err) => inkadeNotifier.error(t("tasks.linksFailedToast"), err) });
  const deleteLink = useDeleteEntityLinkMutation({ onSuccess: () => inkadeNotifier.success(t("tasks.linksRemovedToast")), onError: (err) => inkadeNotifier.error(t("tasks.linksFailedToast"), err) });

  return (
    <div className="flex flex-col gap-2" data-testid="task-links-section">
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
        <Link2Icon className="size-3.5 text-muted-foreground" />
        <span>{t("tasks.linksTitle")}</span>
      </span>
      {links.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">{t("tasks.linksEmpty")}</p>
      ) : (
        <div className="flex flex-col gap-1">
          {links.map((link) => {
            const isOutgoing = link.srcType === CORE_ENTITY_TYPES.byKey.Task && link.srcId === task.id;
            const targetType = isOutgoing ? link.dstType : link.srcType;
            const targetId = (isOutgoing ? link.dstId : link.srcId) ?? "";
            const linkedDoc = targetType === CORE_ENTITY_TYPES.byKey.Document && targetId ? docById.get(asDocumentId(targetId)) : undefined;
            const label = linkedDoc ? resolveDocumentDisplayTitle(linkedDoc, t("common.untitled")) : targetId || link.dstUnresolvedKey || t("common.untitled");
            return (
              <div className="flex items-center justify-between gap-2 rounded-md border border-border/50 bg-muted/20 px-2.5 py-1 text-xs" key={link.id}>
                <div className="flex min-w-0 items-center gap-1.5">
                  <Badge size="sm" variant="outline">{resolveLinkRelationLabel(link.relationKind, t)}</Badge>
                  {targetType === CORE_ENTITY_TYPES.byKey.Document && targetId && onOpenDocument ? (
                    <button className="truncate text-left font-medium text-foreground hover:underline" onClick={() => onOpenDocument(asDocumentId(targetId))} type="button">{label}</button>
                  ) : (
                    <span className="truncate font-medium text-foreground">{label}</span>
                  )}
                </div>
                {!readonly ? (
                  <Button aria-label={t("common.delete")} disabled={deleteLink.isPending} onClick={() => setPendingDeleteLink({ id: link.id, label, targetDocumentId: targetType === CORE_ENTITY_TYPES.byKey.Document && targetId ? asDocumentId(targetId) : null })} size="icon-xs" type="button" variant="ghost">
                    <TrashIcon className="size-3 text-muted-foreground hover:text-destructive-text" />
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
      {!readonly && workspaceDocs.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <DocumentPicker
            ariaLabel={t("tasks.linksAddDocPlaceholder")}
            className="h-7 min-w-36 flex-1 text-xs"
            clearLabel={t("common.clear")}
            documents={workspaceDocs}
            onChange={setSelectedDocId}
            placeholder={t("tasks.linksAddDocPlaceholder")}
            size="xs"
            spaces={spaces}
            value={selectedDocId}
          />
          <Select onValueChange={(v) => v && setRelationKind(v)} value={relationKind}>
            <SelectTrigger className="h-7 w-28 text-xs" size="sm"><SelectValue>{resolveLinkRelationLabel(relationKind, t)}</SelectValue></SelectTrigger>
            <SelectPopup>
              <SelectItem value="relates_to">{t("tasks.linksRelationRelatesTo")}</SelectItem>
              <SelectItem value="blocks">{t("tasks.linksRelationBlocks")}</SelectItem>
              <SelectItem value="derived_from">{t("tasks.linksRelationDerivedFrom")}</SelectItem>
            </SelectPopup>
          </Select>
          <Button className="h-7 sm:h-7" disabled={!selectedDocId} loading={createLink.isPending} onClick={() => selectedDocId && createLink.mutate({ srcType: CORE_ENTITY_TYPES.byKey.Task, srcId: task.id, dstType: CORE_ENTITY_TYPES.byKey.Document, dstId: selectedDocId, relationKind })} size="xs" type="button" variant="outline">
            {t("common.add")}
          </Button>
        </div>
      ) : null}
      <ConfirmActionDialog
        confirmLabel={t("common.delete")}
        description={t("tasks.linkDeleteConfirmDesc", { name: pendingDeleteLink?.label ?? "" })}
        destructive
        onConfirm={() => {
          if (!pendingDeleteLink || deleteLink.isPending) return;
          const { id: linkId, targetDocumentId } = pendingDeleteLink;
          void deleteLink
            .mutateAsync({ linkId, targetDocumentId })
            .then(() => setPendingDeleteLink(null))
            .catch(() => undefined);
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleteLink.isPending) setPendingDeleteLink(null);
        }}
        open={pendingDeleteLink !== null}
        pending={deleteLink.isPending}
        testId="task-link-delete-confirm"
        title={t("tasks.linkDeleteConfirmTitle")}
      />
    </div>
  );
}

export interface TaskDetailLinksAndPropertiesProps {
  readonly task: TaskRecord;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly spaces?: readonly Space[] | undefined;
  readonly readonly: boolean;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onUpdateProperties: (nextProperties: Record<string, unknown>) => void;
}

export function TaskDetailLinksAndProperties({ task, workspaceDocs, spaces = [], readonly, onOpenDocument, onUpdateProperties }: TaskDetailLinksAndPropertiesProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const outgoingQuery = useInkadeEntityLinks({ srcType: CORE_ENTITY_TYPES.byKey.Task, srcId: task.id });
  const incomingQuery = useInkadeEntityLinks({ dstType: CORE_ENTITY_TYPES.byKey.Task, dstId: task.id });
  const schemasQuery = useInkadePropertySchemas({ entityType: CORE_ENTITY_TYPES.byKey.Task });
  const docById = useMemo(() => new Map(workspaceDocs.map((d) => [d.id, d])), [workspaceDocs]);
  const links = useMemo(() => {
    const map = new Map<string, EntityLinkRecord>();
    for (const l of [...(outgoingQuery.data ?? []), ...(incomingQuery.data ?? [])]) map.set(l.id, l);
    return [...map.values()];
  }, [incomingQuery.data, outgoingQuery.data]);
  const customFields = useMemo(() => mergeTaskSchemaFields(schemasQuery.data ?? [], task), [schemasQuery.data, task]);

  return (
    <div className="flex flex-col gap-3 border-t border-border/60 pt-3">
      <TaskLinksSubSection docById={docById} links={links} onOpenDocument={onOpenDocument} readonly={readonly} spaces={spaces} task={task} workspaceDocs={workspaceDocs} />
      {customFields.length > 0 ? (
        <div className="flex flex-col gap-2" data-testid="task-custom-properties-section">
          <span className="text-xs font-medium text-foreground">{t("tasks.customPropertiesTitle")}</span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {customFields.map((field) => (
              <div className="flex flex-col gap-1" key={field.key}>
                <span className="text-[11px] font-medium text-muted-foreground">{field.label}</span>
                <TaskPropertyEditor
                  field={field}
                  onChange={(nextVal) => {
                    const nextProps: Record<string, unknown> = { ...(task.properties ?? {}) };
                    if (nextVal === null || nextVal === undefined || nextVal === "") delete nextProps[field.key];
                    else nextProps[field.key] = nextVal;
                    onUpdateProperties(nextProps);
                  }}
                  readonly={readonly}
                  value={task.properties?.[field.key]}
                />
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
