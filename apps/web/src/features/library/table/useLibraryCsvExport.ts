import {
  formatPropertyScalar,
  type DocumentKind,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { saveBlob } from "@inkade/ui";
import type { Table } from "@tanstack/react-table";
import Papa from "papaparse";
import { useCallback } from "react";
import { DOC_PRIORITY_BADGE_LABELS, extractDocPriority } from "../types.ts";

interface UseLibraryCsvExportOptions {
  readonly table: Table<DocumentSummary>;
  readonly filteredDocs: readonly DocumentSummary[];
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
}

/** Exports currently visible LibraryPowerTable columns and filtered rows to a CSV download. */
export function useLibraryCsvExport({
  table,
  filteredDocs,
  kindLabels,
  spaceById,
}: UseLibraryCsvExportOptions): () => void {
  return useCallback(() => {
    const visibleCols = table
      .getVisibleLeafColumns()
      .filter((col) => col.id !== "__select__" && col.id !== "__actions__");
    const headers = visibleCols.map((col) =>
      typeof col.columnDef.header === "string" ? col.columnDef.header : col.id,
    );
    const dataRows = filteredDocs.map((doc) =>
      visibleCols.map((col) => {
        if (col.id === "title") return doc.title;
        if (col.id === "kind") return kindLabels[doc.kind];
        if (col.id === "space") return spaceById.get(doc.spaceId)?.name ?? doc.spaceId;
        if (col.id === "priority") return DOC_PRIORITY_BADGE_LABELS[extractDocPriority(doc)];
        if (col.id === "tags") return doc.tags.join(", ");
        if (col.id === "updatedAt") return doc.updatedAt;
        if (col.id === "createdAt") return doc.createdAt;
        const val = doc.properties?.[col.id];
        if (val === undefined || val === null) return "";
        return formatPropertyScalar(val);
      }),
    );
    const csvText = Papa.unparse([headers, ...dataRows]);
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
    saveBlob(blob, `inkade-library-${new Date().toISOString().slice(0, 10)}.csv`);
  }, [filteredDocs, kindLabels, spaceById, table]);
}
