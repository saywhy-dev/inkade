import type { DatasetLocale } from "../types.ts";

export function pick(locale: DatasetLocale, en: string, zh: string): string {
  return locale === "zh-CN" ? zh : en;
}
