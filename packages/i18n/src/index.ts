import { enUS } from "./locales/en-US.ts";
import { type InkadeTranslationSchema, zhCN } from "./locales/zh-CN.ts";
import { createInkadeI18nRuntime } from "./runtime.ts";

export const inkadeResources = {
  "zh-CN": { translation: zhCN },
  "en-US": { translation: enUS },
} as const;

const runtime = createInkadeI18nRuntime(inkadeResources);

export const inkadeI18n = runtime.i18n;
export const initInkadeI18n = runtime.initInkadeI18n;
export const ensureInkadeLocaleLoaded = runtime.ensureInkadeLocaleLoaded;
export const getInkadeLocale = runtime.getInkadeLocale;
export const setInkadeLocale = runtime.setInkadeLocale;
export const t = runtime.t;
export const useInkadeTranslation = runtime.useInkadeTranslation;
export const useInkadeLocale = runtime.useInkadeLocale;
export const InkadeI18nProvider = runtime.InkadeI18nProvider;

export {
  DEFAULT_LOCALE,
  detectInitialLocale,
  type InkadeLocale,
  LOCALE_STORAGE_KEY,
  normalizeInkadeLocale,
  SUPPORTED_LOCALES,
} from "./locale.ts";

export { enUS, zhCN };
export type { InkadeTranslationSchema };
