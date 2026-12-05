import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { InkadeI18nProvider } from "@inkade/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { DatePicker, normalizeTimeHmInput, TimePicker } from "./inkade-calendar.tsx";

describe("DatePicker, TimePicker & PreviewCardPopup hygiene", () => {
  it("normalizes valid 24h time strings and rejects out-of-range inputs", () => {
    expect(normalizeTimeHmInput("")).toBe("");
    expect(normalizeTimeHmInput("9:30")).toBe("09:30");
    expect(normalizeTimeHmInput("1430")).toBe("14:30");
    expect(normalizeTimeHmInput("00:00")).toBe("00:00");
    expect(normalizeTimeHmInput("23:59")).toBe("23:59");
    expect(normalizeTimeHmInput("24:00")).toBeNull();
    expect(normalizeTimeHmInput("12:60")).toBeNull();
    expect(normalizeTimeHmInput("abc")).toBeNull();
  });

  it("renders skin-aware DatePicker and TimePicker triggers without browser-native date/time inputs", () => {
    const html = renderToStaticMarkup(
      <InkadeI18nProvider locale="zh-CN">
        <div>
          <DatePicker onChange={() => {}} testId="dp-1" value="2026-12-05" />
          <TimePicker onChange={() => {}} testId="tp-1" value="09:30" />
        </div>
      </InkadeI18nProvider>,
    );

    expect(html).not.toContain('type="date"');
    expect(html).not.toContain('type="time"');
    expect(html).toContain('data-testid="dp-1"');
    expect(html).toContain("2026-12-05");
    expect(html).toContain('data-testid="tp-1"');
    expect(html).toContain("09:30");
  });

  it("defaults PreviewCardPopup to vertical flex-col stacking so child cards never shrink horizontally", () => {
    const src = readFileSync(
      path.resolve(import.meta.dir, "../../primitives/preview-card.tsx"),
      "utf8",
    );
    expect(src).toMatch(/relative flex w-64 flex-col/);
  });

  it("ensures PopoverPopup lets viewportClassName win over className and DatePicker/TimePicker do not pass conflicting p-0", () => {
    const popoverSrc = readFileSync(
      path.resolve(import.meta.dir, "./inkade-popover.tsx"),
      "utf8",
    );
    expect(popoverSrc.indexOf("className,")).toBeLessThan(
      popoverSrc.indexOf("viewportClassName,"),
    );
    const calSrc = readFileSync(path.resolve(import.meta.dir, "./inkade-calendar.tsx"), "utf8");
    expect(calSrc).not.toMatch(/PopoverPopup[^>]*p-0/);
  });
});
