import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { initInkadeI18n } from "@inkade/i18n";
import { toastManager } from "@inkade/ui";
import { formatTimestamp } from "./dates.ts";
import { inkadeNotifier } from "./notifier.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("dates.formatTimestamp extended variants & notifier.withActionAndUndo", () => {
  test("formats date-only, month-day, hm, iso-seconds, and iso-date consistently", () => {
    const sampleIso = "2026-12-06T09:05:42.123Z";
    expect(formatTimestamp(sampleIso, { variant: "iso-date" })).toBe("2026-12-06");
    expect(formatTimestamp(sampleIso, { variant: "iso-seconds" })).toBe("2026-12-06 09:05:42");
    expect(formatTimestamp(sampleIso, { variant: "date-only" })).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(formatTimestamp(sampleIso, { variant: "month-day" })).toMatch(/^\d{2}-\d{2}$/);
    expect(formatTimestamp(sampleIso, { variant: "hm" })).toMatch(/^\d{2}:\d{2}$/);
    expect(formatTimestamp("", { variant: "iso-date" })).toBe("");
    expect(formatTimestamp("invalid", { variant: "iso-date" })).toBe("invalid");
  });

  test("withActionAndUndo opens info toast with undo actionProps and closes on click", async () => {
    const added: Array<Parameters<typeof toastManager.add>[0]> = [];
    const closed: string[] = [];
    const origAdd = toastManager.add.bind(toastManager);
    const origClose = toastManager.close.bind(toastManager);
    toastManager.add = (opts) => {
      added.push(opts);
      return "toast_action_undo";
    };
    toastManager.close = (id) => {
      if (id) closed.push(id);
    };

    let undone = 0;
    const closeHolder: { fn: (() => void) | null } = { fn: null };
    try {
      inkadeNotifier.withActionAndUndo({
        title: "Promoted",
        timeout: 6500,
        undoLabel: "Revert",
        description: ({ close }) => {
          closeHolder.fn = close;
          return "Open";
        },
        onUndo: () => {
          undone += 1;
        },
      });

      expect(added).toHaveLength(1);
      expect(added[0]?.title).toBe("Promoted");
      expect(added[0]?.timeout).toBe(6500);
      expect(added[0]?.actionProps?.children).toBe("Revert");
      closeHolder.fn?.();
      expect(closed).toContain("toast_action_undo");

      added[0]?.actionProps?.onClick?.({} as never);
      await Promise.resolve();
      expect(undone).toBe(1);
    } finally {
      toastManager.add = origAdd;
      toastManager.close = origClose;
    }
  });
});
