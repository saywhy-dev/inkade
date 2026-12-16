import type { InkadeTranslationSchema } from "./locales/zh-CN.ts";
import { zhCN } from "./locales/zh-CN.ts";
import { DEFAULT_LOCALE, type InkadeLocale } from "./locale.ts";
import { createInkadeI18nRuntime } from "./runtime.ts";

/**
 * Lazy `@inkade/i18n/lazy` entry point.
 *
 * The default `@inkade/i18n` entry statically bundles **both** zh-CN and en-US (~456 KiB raw /
 * ~160 KiB gzip in `vendor-i18n`), so every visitor downloads and parses the inactive language
 * before first paint. This entry ships only the default catalog inline and fetches the inactive one
 * through `ensureInkadeLocaleLoaded()` (a dynamic `import()` that the bundler splits into its own
 * on-demand chunk).
 *
 * Hosts that need a synchronous switch to a not-yet-loaded locale must await
 * `ensureInkadeLocaleLoaded(locale)` once (e.g. right after reading the stored preference). Until
 * then i18next falls back to `zh-CN`, so the UI never renders raw keys.
 */
const eagerResources = {
  [DEFAULT_LOCALE]: { translation: zhCN },
} as const;

type LazyCatalogLoader = () => Promise<InkadeTranslationSchema>;

const LAZY_CATALOG_LOADERS: Readonly<Record<InkadeLocale, LazyCatalogLoader>> = {
  "zh-CN": () => Promise.resolve(zhCN),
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

export { zhCN };
export type { InkadeTranslationSchema };
