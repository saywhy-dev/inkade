import { describe, expect, test } from "bun:test";
import { resolveSelectedVisibleBinding } from "./useThreadsWorkspace.ts";

const bindings = [
  { id: "thb_new", lastSyncedAt: "2026-12-10T10:00:00.000Z" },
  { id: "thb_old", lastSyncedAt: "2026-12-09T10:00:00.000Z" },
];

describe("resolveSelectedVisibleBinding", () => {
  test("a filtered-out selection resolves to the empty state, never to another thread", () => {
    expect(resolveSelectedVisibleBinding(bindings, "thb_filtered_out")).toBeNull();
  });

  test("the picked thread wins over the newest one", () => {
    expect(resolveSelectedVisibleBinding(bindings, "thb_old")?.id).toBe("thb_old");
  });

  test("nothing selected auto-previews the newest visible thread", () => {
    expect(resolveSelectedVisibleBinding(bindings, null)?.id).toBe("thb_new");
    expect(resolveSelectedVisibleBinding([], null)).toBeNull();
  });
});
