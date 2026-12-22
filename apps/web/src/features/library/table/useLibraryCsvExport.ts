import {
  formatPropertyScalar,
  todayLocalDateString,
  type DocumentKind,
  type DocumentSummary,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { saveBlob } from "@inkade/ui";
import type { Table } from "@tanstack/react-table";
import Papa from "papaparse";
import { useCallback } from "react";
import { formatDocumentPriorityLabel } from "../document-presenters.ts";
import { BUILTIN_COLUMN_IDS } from "./column-registry.ts";
import { formatSchemaPropertyCsvValue } from "./property-field-strategies.ts";

interface UseLibraryCsvExportOptions {
  readonly table: Table<DocumentSummary>;
  readonly filteredDocs: readonly DocumentSummary[];
  readonly schemaPriorityField?: PropertyFieldDefinition | null | undefined;
  readonly dynamicFields?: readonly PropertyFieldDefinition[] | undefined;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
}

/** Exports currently visible LibraryPowerTable columns and sorted rows to a CSV download. */
export function useLibraryCsvExport({
  table,
  filteredDocs,
  schemaPriorityField,
  dynamicFields = [],
  kindLabels,
  spaceById,
}: UseLibraryCsvExportOptions): (docsOverride?: readonly DocumentSummary[]) => void {
  return useCallback((docsOverride?: readonly DocumentSummary[]) => {
    const visibleCols = table
      .getVisibleLeafColumns()
      .filter(
        (col) =>
          col.id !== BUILTIN_COLUMN_IDS.select && col.id !== BUILTIN_COLUMN_IDS.actions,
      );
    const dynamicFieldByKey = new Map(dynamicFields.map((f) => [f.key, f]));
    const headers = visibleCols.map((col) =>
      typeof col.columnDef.header === "string" ? col.columnDef.header : col.id,
    );
    const orderedRows = table
      .getRowModel()
      .flatRows.filter((row) => !row.getIsGrouped())
      .map((row) => row.original);
    const exportDocs = docsOverride ?? (orderedRows.length > 0 ? orderedRows : filteredDocs);
    const dataRows = exportDocs.map((doc) =>
      visibleCols.map((col) => {
        if (col.id === BUILTIN_COLUMN_IDS.title) return doc.title;
        if (col.id === BUILTIN_COLUMN_IDS.kind) return kindLabels[doc.kind];
        if (col.id === BUILTIN_COLUMN_IDS.space) {
          return spaceById.get(doc.spaceId)?.name ?? doc.spaceId;
        }
        if (col.id === BUILTIN_COLUMN_IDS.priority) {
          return formatDocumentPriorityLabel(doc, schemaPriorityField);
        }
        if (col.id === BUILTIN_COLUMN_IDS.tags) return doc.tags.join(", ");
        if (col.id === BUILTIN_COLUMN_IDS.updatedAt) return doc.updatedAt;
        if (col.id === BUILTIN_COLUMN_IDS.createdAt) return doc.createdAt;
        const val = doc.properties?.[col.id];
        const fieldDef = dynamicFieldByKey.get(col.id);
        return fieldDef
          ? formatSchemaPropertyCsvValue(fieldDef, val)
          : formatPropertyScalar(val);
      }),
    );
    const csvText = Papa.unparse([headers, ...dataRows]);
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
    saveBlob(blob, `inkade-library-${todayLocalDateString()}.csv`);
  }, [dynamicFields, filteredDocs, kindLabels, schemaPriorityField, spaceById, table]);
}
