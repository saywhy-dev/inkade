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

  test("local-* variants render the viewer's wall clock while iso-* stays UTC", () => {
    const iso = "2025-01-15T23:30:00+08:00";
    const parsed = new Date(iso);
    const pad = (value: number): string => String(value).padStart(2, "0");
    const localDate = `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
    const localHm = `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
    const localSeconds = `${localHm}:${pad(parsed.getSeconds())}`;

    expect(formatTimestamp(iso, { variant: "local-date" })).toBe(localDate);
    expect(formatTimestamp(iso, { variant: "local-full" })).toBe(`${localDate} ${localHm}`);
    expect(formatTimestamp(iso, { variant: "local-seconds" })).toBe(`${localDate} ${localSeconds}`);
    expect(formatTimestamp(iso, { variant: "local-short" })).toBe(`${localDate.slice(5)} ${localHm}`);

    // Wire/export shapes stay byte-identical (UTC).
    expect(formatTimestamp(iso, { variant: "iso-full" })).toBe("2025-01-15 15:30");
    expect(formatTimestamp(iso, { variant: "iso-seconds" })).toBe("2025-01-15 15:30:00");
    expect(formatTimestamp(iso, { variant: "iso-date" })).toBe("2025-01-15");
  });

  test("local-* variants never throw on invalid input", () => {
    expect(formatTimestamp("not-a-date", { variant: "local-full" })).toBe("not-a-date");
    expect(formatTimestamp("", { variant: "local-date" })).toBe("");
  });
});
