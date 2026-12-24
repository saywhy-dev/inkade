import { enUSClipper } from "./locales/en-US/clipper.ts";
import { enUSCommon } from "./locales/en-US/common.ts";
import { zhCNClipper } from "./locales/zh-CN/clipper.ts";
import { zhCNCommon } from "./locales/zh-CN/common.ts";
import { createInkadeI18nRuntime } from "./runtime.ts";

/**
 * Namespaces the Inkade Clipper scoped runtime (`content-page-ui.js` and background worker)
 * renders: the full `clipper.*` namespace, plus only the exact `common.*` and `desktop.*` keys
 * actually referenced by scoped surfaces.
 *
 * Every string is picked straight from the canonical `locales/{zh-CN,en-US}/*` catalogs — there
 * is no second copy of any string — while dropping unused `common.*` / `nav.*` / `dialogs.*` /
 * `cmdk.*` entries so the injected content script stays lean.
 */
export const clipperResources = {
  "zh-CN": {
    translation: {
      ...zhCNClipper,
      common: {
        cancel: zhCNCommon.common.cancel,
        close: zhCNCommon.common.close,
        undo: zhCNCommon.common.undo,
        unknownError: zhCNCommon.common.unknownError,
      },
      desktop: {
        captureSuccessDaily: zhCNCommon.desktop.captureSuccessDaily,
      },
    },
  },
  "en-US": {
    translation: {
      ...enUSClipper,
      common: {
        cancel: enUSCommon.common.cancel,
        close: enUSCommon.common.close,
        undo: enUSCommon.common.undo,
        unknownError: enUSCommon.common.unknownError,
      },
      desktop: {
        captureSuccessDaily: enUSCommon.desktop.captureSuccessDaily,
      },
    },
  },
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
