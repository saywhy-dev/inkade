import { describe, expect, it } from "bun:test";
import { canResetEmptyKind, resolveEmptyKind } from "./empty-state-resolver.ts";

describe("empty-state-resolver", () => {
  it("returns 'none' whenever the unfiltered collection has visible data", () => {
    expect(resolveEmptyKind({ hasData: true, hasFilters: false, hasQuery: false })).toBe("none");
    expect(resolveEmptyKind({ hasData: true, hasFilters: true, hasQuery: true })).toBe("none");
    expect(canResetEmptyKind("none")).toBe(false);
  });

  it("distinguishes empty-data from empty-filter and enables reset only for empty-filter", () => {
    const emptyData = resolveEmptyKind({ hasData: false, hasFilters: false, hasQuery: false });
    expect(emptyData).toBe("empty-data");
    expect(canResetEmptyKind(emptyData)).toBe(false);

    const emptyFilter = resolveEmptyKind({ hasData: false, hasFilters: true, hasQuery: false });
    expect(emptyFilter).toBe("empty-filter");
    expect(canResetEmptyKind(emptyFilter)).toBe(true);

    const emptyQuery = resolveEmptyKind({ hasData: false, hasFilters: false, hasQuery: true });
    expect(emptyQuery).toBe("empty-filter");
    expect(canResetEmptyKind(emptyQuery)).toBe(true);
  });
});
