import "../../../test-utils/bootstrap-dom.ts";
import { describe, expect, test } from "bun:test";
import { installWebDomHarness } from "../../../test-utils/dom-harness.ts";
import { buildSchemaRowDragBinding } from "./SchemaFieldRow.tsx";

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
});
