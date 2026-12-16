import type { InkadeTranslationSchema } from "./locales/zh-CN.ts";
import type { InkadeLocale } from "./locale.ts";
import { createInkadeI18nRuntime } from "./runtime.ts";

/**
 * Mobile-editor i18n entry point: **no** catalog ships in the boot chunk.
 *
 * Both `zh-CN` and `en-US` are fetched as separate dynamic chunks. A host preloads exactly the
 * active locale before mount via `ensureInkadeLocaleLoaded()`; later runtime switches (native host
 * messages, `<InkadeI18nProvider locale=...>`, `setInkadeLocale`) load the other catalog on demand
 * through the same `createInkadeI18nRuntime` controller used by every other entry point.
 *
 * The main Web app keeps `@inkade/i18n` (eager default + lazy inactive) via its own Vite alias;
 * this entry is selected only by the mobile-editor build.
 */
const eagerResources = {} as const;

type LazyCatalogLoader = () => Promise<InkadeTranslationSchema>;

const LAZY_CATALOG_LOADERS: Readonly<Record<InkadeLocale, LazyCatalogLoader>> = {
  "zh-CN": () => import("./locales/zh-CN.ts").then((module) => module.zhCN),
  "en-US": () => import("./locales/en-US.ts").then((module) => module.enUS),
};

const runtime = createInkadeI18nRuntime(eagerResources, {
  loadLocaleBundle: async (locale, instance) => {
    const catalog = await LAZY_CATALOG_LOADERS[locale]();
    instance.addResourceBundle(locale, "translation", catalog, true, true);
  },
});

export const inkadeEagerResources = eagerResources;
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

export type { InkadeTranslationSchema };
