import { enUSClipper } from "./locales/en-US/clipper.ts";
import { enUSCommon } from "./locales/en-US/common.ts";
import { zhCNClipper } from "./locales/zh-CN/clipper.ts";
import { zhCNCommon } from "./locales/zh-CN/common.ts";
import { createInkadeI18nRuntime } from "./runtime.ts";

/**
 * Namespaces the Inkade Clipper renders: the extension shell (`clipper.*`), plus the shared
 * primitives, validation messages, and capture toasts that live in `common.*` /
 * `validation.*` / `desktop.*` inside the common catalog.
 *
 * These slices are spread straight from the canonical `locales/{zh-CN,en-US}/*` catalogs — there
 * is no second copy of any string. The Web/Editor/Graph/Calendar/Mobile namespaces are simply
 * never imported, so an injected content script ships ~1/5 of the catalog instead of all 4.5k
 * keys of the whole product.
 */
export const clipperResources = {
  "zh-CN": { translation: { ...zhCNClipper, ...zhCNCommon } },
  "en-US": { translation: { ...enUSClipper, ...enUSCommon } },
} as const;

const runtime = createInkadeI18nRuntime(clipperResources);

export const clipperI18n = runtime.i18n;
export const initInkadeI18n = runtime.initInkadeI18n;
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
