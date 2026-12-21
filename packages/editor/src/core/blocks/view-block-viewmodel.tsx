import {
  asSpaceId,
  asWorkspaceId,
  DOCUMENT_KINDS,
  formatPropertyScalar,
  isSafeExternalUrl,
  PROPERTY_FIELD_TYPES,
  PROPERTY_NUMBER_FORMATS,
} from "@inkade/core/pure";
import type {
  DocumentSummary,
  PropertyFieldDefinition,
  PropertyFieldType,
  Space,
  ViewQueryDocumentItem,
} from "@inkade/core";
import { Badge, DocumentKindIcon, PropertyOptionPill, TagPill } from "@inkade/ui";
import { ExternalLinkIcon } from "@inkade/ui/icons";
import React from "react";
import { formatDocumentKindLabel } from "../document-kind-labels.ts";
import { formatIsoDatePrefix, type InkadeTranslate } from "../editor-formatters.ts";
import type { EditorWorkspaceDocSummary } from "../editor-surface-context.tsx";

const UNASSIGNED_VIEW_GROUP_KEY = "inkade:unassigned" as const;

export interface BuiltinViewColumnSpec {
  readonly key: "title" | "kind" | "updatedAt" | "createdAt" | "tags";
  readonly headerKey:
    | "inkadeView.colTitle"
    | "inkadeView.colKind"
    | "inkadeView.colUpdatedAt"
    | "inkadeView.colTags";
  readonly accessor: (row: ViewQueryDocumentItem) => string;
}

const BUILTIN_VIEW_COLUMNS: Readonly<Record<string, BuiltinViewColumnSpec>> = {
  title: {
    key: "title",
    headerKey: "inkadeView.colTitle",
    accessor: (row) => row.title,
  },
  kind: {
    key: "kind",
    headerKey: "inkadeView.colKind",
    accessor: (row) => row.kind,
  },
  updatedAt: {
    key: "updatedAt",
    headerKey: "inkadeView.colUpdatedAt",
    accessor: (row) => row.updatedAt,
  },
  createdAt: {
    key: "createdAt",
    headerKey: "inkadeView.colUpdatedAt",
    accessor: (row) => row.createdAt,
  },
  tags: {
    key: "tags",
    headerKey: "inkadeView.colTags",
    accessor: (row) => row.tags.join(", "),
  },
};

export function resolveViewColumnHeader(
  colKey: string,
  schemaField: PropertyFieldDefinition | undefined,
  t: InkadeTranslate,
): string {
  if (schemaField?.label) return schemaField.label;
  const builtin = BUILTIN_VIEW_COLUMNS[colKey];
  if (builtin) {
    return colKey === "createdAt" ? "createdAt" : t(builtin.headerKey);
  }
  return colKey;
}

export function resolveViewColumnAccessor(
  row: ViewQueryDocumentItem,
  colKey: string,
): unknown {
  const builtin = BUILTIN_VIEW_COLUMNS[colKey];
  if (builtin) {
    return builtin.accessor(row);
  }
  const raw = row.properties?.[colKey];
  return Array.isArray(raw) ? raw.join(", ") : (raw ?? "");
}

export function toFallbackDocumentSummaries(
  workspaceDocs: readonly EditorWorkspaceDocSummary[],
): readonly DocumentSummary[] {
  return workspaceDocs.map((doc) => {
    const base = {
      id: doc.id,
      workspaceId: asWorkspaceId("local"),
      spaceId: asSpaceId(doc.spaceId ?? "spc_default"),
      visibility: "user" as const,
      trustTier: "owner_authored" as const,
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      title: doc.title,
      icon: null,
      docStatus: null,
      slug: doc.slug,
      dailyDate: null,
      excerpt: doc.excerpt,
      tags: doc.tags ?? [],
      sourceUrl: null,
      sourceMeta: null,
      properties: {},
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human" as const,
      trashedAt: null,
      trashGeneration: null,
      createdAt: "",
      updatedAt: "",
    };
    if (doc.kind === DOCUMENT_KINDS.byKey.Clip) return { ...base, kind: "clip" as const };
    if (doc.kind === DOCUMENT_KINDS.byKey.Outline) return { ...base, kind: "outline" as const };
    return { ...base, kind: "article" as const };
  });
}

type FieldRenderer = (
  raw: unknown,
  fieldDef: PropertyFieldDefinition | undefined,
  t: InkadeTranslate,
) => React.ReactNode;

const VIEW_FIELD_RENDERERS: Readonly<Partial<Record<PropertyFieldType, FieldRenderer>>> = {
  select: (raw, fieldDef) => {
    if (typeof raw !== "string") {
      return <span className="text-xs text-foreground">{formatPropertyScalar(raw)}</span>;
    }
    const opt = fieldDef?.options.find((o) => o.value === raw);
    return <PropertyOptionPill color={opt?.color} label={opt?.label ?? raw} />;
  },
  multi_select: (raw, fieldDef) => {
    if (!Array.isArray(raw)) {
      return <span className="text-xs text-foreground">{formatPropertyScalar(raw)}</span>;
    }
    return (
      <div className="flex flex-wrap gap-1">
        {raw.slice(0, 3).map((item) => {
          const val = String(item);
          const opt = fieldDef?.options.find((o) => o.value === val);
          return <PropertyOptionPill color={opt?.color} key={val} label={opt?.label ?? val} />;
        })}
      </div>
    );
  },
  checkbox: (raw, _fieldDef, t) => (
    <Badge size="sm" variant={raw ? "success" : "secondary"}>
      {raw ? t("schema.checkboxEnabled") : t("schema.checkboxDisabled")}
    </Badge>
  ),
  number: (raw, fieldDef) => {
    if (typeof raw !== "number") {
      return <span className="text-xs text-foreground">{formatPropertyScalar(raw)}</span>;
    }
    const unit = fieldDef?.numberUnit ? ` ${fieldDef.numberUnit}` : "";
    return (
      <span className="font-mono text-xs tabular-nums">
        {fieldDef?.numberFormat === PROPERTY_NUMBER_FORMATS.byKey.Percent ? `${raw}%` : `${raw}${unit}`}
      </span>
    );
  },
  url: (raw) => {
    if (typeof raw !== "string") {
      return <span className="text-xs text-foreground">{formatPropertyScalar(raw)}</span>;
    }
    // `properties.url` is agent/MCP/import-authored data, so it goes through the same allowlist as
    // every other href sink. Unsafe schemes (`javascript:`, `data:`, `file:`, `inkade:`) render as
    // inert text instead of a clickable navigation target.
    if (!isSafeExternalUrl(raw)) {
      return <span className="text-xs text-foreground">{raw}</span>;
    }
    return (
      <a
        className="inline-flex max-w-[180px] items-center gap-1 truncate text-xs text-primary hover:underline"
        href={raw}
        onClick={(e) => e.stopPropagation()}
        rel="noreferrer noopener"
        target="_blank"
      >
        <span className="truncate">{raw}</span>
        <ExternalLinkIcon className="size-3 shrink-0" />
      </a>
    );
  },
};

export function renderDynamicCellValue(
  doc: ViewQueryDocumentItem,
  colKey: string,
  fieldDef: PropertyFieldDefinition | undefined,
  t: InkadeTranslate,
): React.ReactNode {
  if (colKey === "kind") {
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
        <DocumentKindIcon kind={doc.kind} size="xs" />
        <span>{formatDocumentKindLabel(doc.kind, t)}</span>
      </span>
    );
  }
  if (colKey === "tags") {
    return doc.tags.length > 0 ? (
      <div className="flex flex-wrap gap-1">
        {doc.tags.slice(0, 3).map((tag) => (
          <TagPill key={tag} size="sm" tag={tag} />
        ))}
      </div>
    ) : (
      <span className="text-muted-foreground/50">-</span>
    );
  }
  if (colKey === "updatedAt" || colKey === "createdAt") {
    const rawDate = colKey === "updatedAt" ? doc.updatedAt : doc.createdAt;
    const formatted = formatIsoDatePrefix(rawDate);
    return (
      <span className="font-mono text-xs text-muted-foreground tabular-nums">
        {formatted || "-"}
      </span>
    );
  }

  const raw = doc.properties?.[colKey];
  if (raw === null || raw === undefined || raw === "") {
    return <span className="text-muted-foreground/50">-</span>;
  }

  const typedRenderer = fieldDef?.type ? VIEW_FIELD_RENDERERS[fieldDef.type] : undefined;
  if (typedRenderer) {
    return typedRenderer(raw, fieldDef, t);
  }
  if (typeof raw === "boolean") {
    return VIEW_FIELD_RENDERERS.checkbox!(raw, fieldDef, t);
  }
  if (Array.isArray(raw)) {
    return <span className="text-xs text-foreground">{raw.map(formatPropertyScalar).join(", ")}</span>;
  }
  return <span className="text-xs text-foreground">{formatPropertyScalar(raw)}</span>;
}

export interface BoardGroupBucket {
  readonly key: string;
  readonly label: string;
  readonly color?: string | undefined;
  readonly docs: readonly ViewQueryDocumentItem[];
}

export function buildViewBoardGroups(params: {
  readonly documents: readonly ViewQueryDocumentItem[];
  readonly schemaFields: readonly PropertyFieldDefinition[];
  readonly schemaByKey: ReadonlyMap<string, PropertyFieldDefinition>;
  readonly spaceById: ReadonlyMap<string, Pick<Space, "id" | "name" | "color" | "icon">>;
  readonly configuredGroupBy?: string | undefined;
  readonly t: InkadeTranslate;
}): readonly BoardGroupBucket[] {
  const { documents, schemaFields, schemaByKey, spaceById, configuredGroupBy, t } = params;
  const groupKey =
    configuredGroupBy ??
    schemaFields.find((f) => f.type === PROPERTY_FIELD_TYPES.byKey.Select)?.key ??
    "kind";
  const fieldDef = schemaByKey.get(groupKey);
  const orderedKeys: string[] = [];
  const grouped = new Map<string, ViewQueryDocumentItem[]>();

  if (fieldDef?.type === PROPERTY_FIELD_TYPES.byKey.Select) {
    for (const opt of fieldDef.options) {
      orderedKeys.push(opt.value);
      grouped.set(opt.value, []);
    }
  }

  for (const item of documents) {
    const rawVal =
      groupKey === "kind"
        ? item.kind
        : groupKey === "spaceId"
          ? (spaceById.get(item.spaceId)?.name ?? item.spaceId)
          : item.properties?.[groupKey];
    const bucketStr = formatPropertyScalar(rawVal);
    const bucket = bucketStr.trim() !== "" ? bucketStr : UNASSIGNED_VIEW_GROUP_KEY;
    if (!grouped.has(bucket)) {
      orderedKeys.push(bucket);
      grouped.set(bucket, []);
    }
    grouped.get(bucket)?.push(item);
  }

  return orderedKeys.map((key) => {
    const opt = fieldDef?.options.find((o) => o.value === key);
    const label =
      key === UNASSIGNED_VIEW_GROUP_KEY
        ? t("board.unassignedColumn")
        : (opt?.label ?? key);
    return {
      key,
      label,
      color: opt?.color,
      docs: grouped.get(key) ?? [],
    };
  });
}
