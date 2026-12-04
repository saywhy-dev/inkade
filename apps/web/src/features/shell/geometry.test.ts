import { describe, expect, it } from "bun:test";
import { resolveReaderMeasureClass, resolveWidthContainerClass } from "./geometry.ts";

describe("shell geometry WidthScope & reader measure", () => {
  it("resolves all four readerMeasure stops via L1 CSS tokens", () => {
    expect(resolveReaderMeasureClass("65ch")).toBe("mx-auto max-w-[var(--inkade-measure-narrow)]");
    expect(resolveReaderMeasureClass("72ch")).toBe("mx-auto max-w-[var(--inkade-measure-default)]");
    expect(resolveReaderMeasureClass("88ch")).toBe("mx-auto max-w-[var(--inkade-measure-wide)]");
    expect(resolveReaderMeasureClass("full")).toBe("max-w-none");
  });

  it("enforces flush full-width on split-pane and board-or-agenda regardless of canvas preferences", () => {
    expect(resolveWidthContainerClass({ kind: "split-pane" })).toBe("max-w-none");
    expect(resolveWidthContainerClass({ kind: "board-or-agenda" })).toBe("max-w-none");
  });

  it("honors centered vs fluid strictly for single-column scopes", () => {
    expect(resolveWidthContainerClass({ kind: "single-column", canvasWidth: "fluid" })).toBe(
      "max-w-none",
    );
    expect(resolveWidthContainerClass({ kind: "single-column", canvasWidth: "centered" })).toBe(
      "mx-auto max-w-[960px]",
    );
  });

  it("delegates reader scope to resolveReaderMeasureClass", () => {
    expect(resolveWidthContainerClass({ kind: "reader", measure: "65ch" })).toBe(
      resolveReaderMeasureClass("65ch"),
    );
    expect(resolveWidthContainerClass({ kind: "reader", measure: "72ch" })).toBe(
      resolveReaderMeasureClass("72ch"),
    );
    expect(resolveWidthContainerClass({ kind: "reader", measure: "88ch" })).toBe(
      resolveReaderMeasureClass("88ch"),
    );
    expect(resolveWidthContainerClass({ kind: "reader", measure: "full" })).toBe(
      resolveReaderMeasureClass("full"),
    );
  });
});
