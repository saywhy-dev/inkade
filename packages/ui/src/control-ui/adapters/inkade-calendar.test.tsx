import { describe, expect, it } from "bun:test";
import { InkadeI18nProvider } from "@inkade/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { DatePicker, normalizeTimeHmInput, TimePicker } from "./inkade-calendar.tsx";

describe("DatePicker & TimePicker contracts", () => {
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

    const sizesHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="zh-CN">
        <div>
          <DatePicker onChange={() => {}} size="xs" testId="dp-xs" value="" />
          <DatePicker onChange={() => {}} size="sm" testId="dp-sm" value="" />
          <DatePicker onChange={() => {}} size="default" testId="dp-default" value="" />
          <DatePicker onChange={() => {}} size="lg" testId="dp-lg" value="" />
        </div>
      </InkadeI18nProvider>,
    );
    expect(sizesHtml).toContain("h-7 px-2 text-xs gap-1.5 sm:h-6");
    expect(sizesHtml).toContain("h-8 px-2.5 text-sm gap-1.5 sm:h-7");
    expect(sizesHtml).toContain("h-9 px-3 text-base sm:text-sm gap-2 sm:h-8");
    expect(sizesHtml).toContain("h-10 px-3.5 text-base sm:text-sm gap-2 sm:h-9");
    expect(sizesHtml).toContain("focus-visible:outline-[var(--border-focus)]");
  });
});
