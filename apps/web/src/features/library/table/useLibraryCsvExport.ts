import {
  formatPropertyScalar,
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
import { formatDocumentPriorityLabel } from "../types.ts";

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
}: UseLibraryCsvExportOptions): () => void {
  return useCallback(() => {
    const visibleCols = table
      .getVisibleLeafColumns()
      .filter((col) => col.id !== "__select__" && col.id !== "__actions__");
    const dynamicFieldByKey = new Map(dynamicFields.map((f) => [f.key, f]));
    const headers = visibleCols.map((col) =>
      typeof col.columnDef.header === "string" ? col.columnDef.header : col.id,
    );
    const orderedRows = table
      .getRowModel()
      .flatRows.filter((row) => !row.getIsGrouped())
      .map((row) => row.original);
    const exportDocs = orderedRows.length > 0 ? orderedRows : filteredDocs;
    const dataRows = exportDocs.map((doc) =>
      visibleCols.map((col) => {
        if (col.id === "title") return doc.title;
        if (col.id === "kind") return kindLabels[doc.kind];
        if (col.id === "space") return spaceById.get(doc.spaceId)?.name ?? doc.spaceId;
        if (col.id === "priority") return formatDocumentPriorityLabel(doc, schemaPriorityField);
        if (col.id === "tags") return doc.tags.join(", ");
        if (col.id === "updatedAt") return doc.updatedAt;
        if (col.id === "createdAt") return doc.createdAt;
        const val = doc.properties?.[col.id];
        if (val === undefined || val === null) return "";
        const fieldDef = dynamicFieldByKey.get(col.id);
        if (fieldDef?.type === "select") {
          const scalar = formatPropertyScalar(val);
          return fieldDef.options.find((opt) => opt.value === scalar)?.label ?? scalar;
        }
        if (fieldDef?.type === "multi_select" && Array.isArray(val)) {
          return val
            .map((entry) => {
              const scalar = formatPropertyScalar(entry);
              return fieldDef.options.find((opt) => opt.value === scalar)?.label ?? scalar;
            })
            .join(", ");
        }
        return formatPropertyScalar(val);
      }),
    );
    const csvText = Papa.unparse([headers, ...dataRows]);
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
    saveBlob(blob, `inkade-library-${new Date().toISOString().slice(0, 10)}.csv`);
  }, [dynamicFields, filteredDocs, kindLabels, schemaPriorityField, spaceById, table]);
}
