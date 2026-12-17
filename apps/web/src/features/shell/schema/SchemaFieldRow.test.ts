import "../../../test-utils/bootstrap-dom.ts";
import { describe, expect, test } from "bun:test";
import { InkadeI18nProvider } from "@inkade/i18n";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installWebDomHarness } from "../../../test-utils/dom-harness.ts";
import { WorkspacePaginationFooter } from "../../shared/WorkspacePaginationFooter.tsx";
import {
  buildSchemaRowDragBinding,
  resolveSchemaDropTargetIndex,
  SchemaFieldRow,
} from "./SchemaFieldRow.tsx";

describe("schema field row drag handle", () => {
  test("binds the real grip element, never the row or its inputs", () => {
    const harness = installWebDomHarness();
    try {
      const row = document.createElement("div");
      const handle = document.createElement("button");
      const input = document.createElement("input");
      row.append(handle, input);

      const binding = buildSchemaRowDragBinding({ rowEl: row, handleEl: handle, index: 3 });
      expect(binding).not.toBeNull();
      expect(binding!.element).toBe(row);
      expect(binding!.dragHandle).toBe(handle);
      expect(binding!.dragHandle).not.toBe(input);
      expect(binding!.getInitialData()).toEqual({ type: "schema-field-row", index: 3 });

      expect(buildSchemaRowDragBinding({ rowEl: row, handleEl: null, index: 0 })).toBeNull();
      expect(buildSchemaRowDragBinding({ rowEl: null, handleEl: handle, index: 0 })).toBeNull();
    } finally {
      harness.cleanup();
    }
  });

  test("resolves adjusted insertion indices across top and bottom edges without off-by-one drift", () => {
    expect(resolveSchemaDropTargetIndex(0, 2, "top")).toBe(1);
    expect(resolveSchemaDropTargetIndex(0, 2, "bottom")).toBe(2);
    expect(resolveSchemaDropTargetIndex(3, 1, "top")).toBe(1);
    expect(resolveSchemaDropTargetIndex(3, 1, "bottom")).toBe(2);
    expect(resolveSchemaDropTargetIndex(1, 2, "top")).toBeNull();
    expect(resolveSchemaDropTargetIndex(2, 1, "bottom")).toBeNull();
    expect(resolveSchemaDropTargetIndex(1, 1, "top")).toBeNull();
  });

  test("renders positioned SchemaFieldRow without legacy whole-row highlight and WorkspacePaginationFooter with vertical padding", () => {
    const rowHtml = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(SchemaFieldRow, {
          draft: {
            localId: "fld_1",
            key: "status",
            label: "Status",
            type: "text",
            optionsText: "",
            numberFormat: "plain",
            numberUnit: "",
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
          index: 0,
          readOnly: false,
          typeLabels: {
            text: "Text",
            number: "Number",
            checkbox: "Checkbox",
            date: "Date",
            select: "Select",
            multi_select: "Multi-select",
            url: "URL",
            relation_doc: "Relation",
          },
          onChange: () => {},
          onRemove: () => {},
          onReorder: () => {},
        }),
      }),
    );
    expect(rowHtml).toContain("relative flex flex-col");
    expect(rowHtml).not.toContain("bg-brand-subtle/30");

    const footerHtml = renderToStaticMarkup(
      React.createElement(WorkspacePaginationFooter, {
        summaryText: "10 of 20",
        hasMore: true,
        isFetchingNextPage: false,
        onLoadMore: () => {},
      }),
    );
    expect(footerHtml).toContain("py-2");
  });
});
