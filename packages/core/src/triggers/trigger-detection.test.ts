import { describe, expect, it } from "bun:test";
import { detectEditorTrigger, triggersEqual, type TriggerMatch } from "./trigger-detection.ts";

describe("packages/core trigger-detection", () => {
  it("detects wikilink, blockref, slash, and mention triggers with accurate ranges", () => {
    expect(detectEditorTrigger("Read [[Arch", 11)).toEqual({
      kind: "wikilink",
      query: "Arch",
      rangeFrom: 5,
      rangeTo: 11,
    });

    expect(detectEditorTrigger("Ref ((nod_1", 11)).toEqual({
      kind: "blockref",
      query: "nod_1",
      rangeFrom: 4,
      rangeTo: 11,
    });

    expect(detectEditorTrigger("/head", 5)).toEqual({
      kind: "slash",
      query: "head",
      rangeFrom: 0,
      rangeTo: 5,
    });

    expect(detectEditorTrigger("Insert /code", 12)).toEqual({
      kind: "slash",
      query: "code",
      rangeFrom: 7,
      rangeTo: 12,
    });

    expect(detectEditorTrigger("Ask @today", 10)).toEqual({
      kind: "mention",
      query: "today",
      rangeFrom: 4,
      rangeTo: 10,
    });
  });

  it("ignores closed or mid-word triggers such as URLs and emails", () => {
    expect(detectEditorTrigger("https://inkade.app/docs", 23)).toBeNull();
    expect(detectEditorTrigger("team@inkade.app", 15)).toBeNull();
    expect(detectEditorTrigger("Done [[Spec]] ", 14)).toBeNull();
    expect(detectEditorTrigger("Done ((nod_1)) ", 15)).toBeNull();
  });

  it("compares trigger matches structurally via triggersEqual", () => {
    const a: TriggerMatch = { kind: "slash", query: "call", rangeFrom: 0, rangeTo: 5 };
    const b: TriggerMatch = { kind: "slash", query: "call", rangeFrom: 0, rangeTo: 5 };
    const c: TriggerMatch = { kind: "slash", query: "callout", rangeFrom: 0, rangeTo: 8 };

    expect(triggersEqual(null, null)).toBe(true);
    expect(triggersEqual(a, null)).toBe(false);
    expect(triggersEqual(a, b)).toBe(true);
    expect(triggersEqual(a, c)).toBe(false);
  });
});
