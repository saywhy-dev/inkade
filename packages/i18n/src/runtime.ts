import i18next, {
  type i18n as I18nInstance,
  type Resource,
  type TFunction,
} from "i18next";
import React, { useCallback, useEffect, useState } from "react";
import { I18nextProvider, initReactI18next, useTranslation } from "react-i18next";
import {
  DEFAULT_LOCALE,
  detectInitialLocale,
  type InkadeLocale,
  normalizeInkadeLocale,
  SUPPORTED_LOCALES,
  syncDocumentLang,
  writeStoredLocale,
} from "./locale.ts";
import type { InkadeTranslationSchema } from "./locales/zh-CN.ts";

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "translation";
    resources: {
      translation: InkadeTranslationSchema;
    };
  }
}

export interface CreateInkadeI18nRuntimeOptions {
  /**
   * Registers the catalog for `locale` before it is switched to. Eager entry points already carry
   * every bundle (so this is never called); `@inkade/i18n/lazy` supplies a dynamic `import()` so the
   * inactive locale is fetched on demand instead of shipping in the boot chunk.
   */
  readonly loadLocaleBundle?:
    | ((locale: InkadeLocale, instance: I18nInstance) => Promise<void>)
    | undefined;
}

function createLocaleSwitchController(
  inkadeI18n: I18nInstance,
  loadLocaleBundle: CreateInkadeI18nRuntimeOptions["loadLocaleBundle"],
) {
  let localeSwitchSeq = 0;
  const pendingLoads = new Map<InkadeLocale, Promise<void>>();

  function loadLocaleOnce(locale: InkadeLocale): Promise<void> {
    if (inkadeI18n.hasResourceBundle(locale, "translation") || !loadLocaleBundle) {
      return Promise.resolve();
    }
    const existing = pendingLoads.get(locale);
    if (existing) return existing;
    const pending = loadLocaleBundle(locale, inkadeI18n).finally(() => {
      pendingLoads.delete(locale);
    });
    pendingLoads.set(locale, pending);
    return pending;
  }

  function applyLocaleChange(locale: InkadeLocale): void {
    const seq = ++localeSwitchSeq;
    if (!inkadeI18n.hasResourceBundle(locale, "translation") && loadLocaleBundle) {
      void loadLocaleOnce(locale)
        .then(() => {
          if (seq !== localeSwitchSeq) return;
          return inkadeI18n.changeLanguage(locale);
        })
        .catch(() => {
          // intentional-fallback: keep fallback catalog active if dynamic locale chunk fails
        });
      return;
    }
    void inkadeI18n.changeLanguage(locale);
  }

  return { loadLocaleOnce, applyLocaleChange };
}

/**
 * Builds an isolated i18next runtime over an explicit resource bundle.
 *
 * Every `@inkade/i18n/*` entry point is the same runtime implementation bound to a different
 * resource slice, so a host surface (Web, Desktop, Clipper popup, injected content script) can
 * ship exactly the catalog namespaces it renders while sharing 100% of the behaviour, key
 * typing, and zh-CN/en-US single source of truth.
 */
export function createInkadeI18nRuntime(
  resources: Resource,
  options: CreateInkadeI18nRuntimeOptions = {},
) {
  const inkadeI18n: I18nInstance = i18next.createInstance();

  void inkadeI18n.use(initReactI18next).init({
    resources,
    lng: detectInitialLocale(),
    fallbackLng: DEFAULT_LOCALE,
    supportedLngs: [...SUPPORTED_LOCALES],
    defaultNS: "translation",
    interpolation: {
      escapeValue: false,
    },
    react: {
      useSuspense: false,
    },
    showSupportNotice: false,
    initImmediate: false,
  });

  syncDocumentLang(normalizeInkadeLocale(inkadeI18n.language));

  const { loadLocaleOnce, applyLocaleChange } = createLocaleSwitchController(
    inkadeI18n,
    options.loadLocaleBundle,
  );

  function initInkadeI18n(locale?: InkadeLocale): InkadeLocale {
    const target = locale ?? detectInitialLocale();
    if (
      inkadeI18n.language !== target ||
      !inkadeI18n.hasResourceBundle(target, "translation")
    ) {
      applyLocaleChange(target);
    }
    syncDocumentLang(target);
    return target;
  }

  function getInkadeLocale(): InkadeLocale {
    return normalizeInkadeLocale(inkadeI18n.language);
  }

  function setInkadeLocale(locale: InkadeLocale): void {
    writeStoredLocale(locale);
    syncDocumentLang(locale);
    applyLocaleChange(locale);
  }

  /**
   * Guarantees `locale` (defaults to the detected/preferred locale) is available and switches to it.
   * Eager runtimes resolve on the next microtask; lazy runtimes await the catalog's dynamic import
   * first, so callers never observe untranslated keys after the promise settles.
   */
  async function ensureInkadeLocaleLoaded(locale?: InkadeLocale): Promise<InkadeLocale> {
    const target = locale ?? detectInitialLocale();
    await loadLocaleOnce(target);
    setInkadeLocale(target);
    return target;
  }

  const t: TFunction<"translation", undefined> = inkadeI18n.t.bind(inkadeI18n);
  const useInkadeTranslation = () => useTranslation("translation", { i18n: inkadeI18n });
  const useInkadeLocale = createUseInkadeLocale(inkadeI18n, getInkadeLocale, setInkadeLocale);
  const InkadeI18nProvider = createInkadeI18nProvider(inkadeI18n, setInkadeLocale);

  return {
    i18n: inkadeI18n,
    resources,
    initInkadeI18n,
    ensureInkadeLocaleLoaded,
    getInkadeLocale,
    setInkadeLocale,
    t,
    useInkadeTranslation,
    useInkadeLocale,
    InkadeI18nProvider,
  };
}

function createUseInkadeLocale(
  inkadeI18n: I18nInstance,
  getInkadeLocale: () => InkadeLocale,
  setInkadeLocale: (next: InkadeLocale) => void,
) {
  return function useInkadeLocale(): {
    readonly locale: InkadeLocale;
    readonly setLocale: (next: InkadeLocale) => void;
    readonly locales: readonly InkadeLocale[];
  } {
    const [locale, setLocaleState] = useState<InkadeLocale>(() => getInkadeLocale());

    useEffect(() => {
      const onChanged = (lng: string) => {
        setLocaleState(normalizeInkadeLocale(lng));
      };
      inkadeI18n.on("languageChanged", onChanged);
      return () => {
        inkadeI18n.off("languageChanged", onChanged);
      };
    }, []);

    const updateLocale = useCallback((next: InkadeLocale) => {
      setInkadeLocale(next);
    }, []);

    return { locale, setLocale: updateLocale, locales: SUPPORTED_LOCALES };
  };
}

function createInkadeI18nProvider(
  inkadeI18n: I18nInstance,
  setInkadeLocale: (next: InkadeLocale) => void,
) {
  return function InkadeI18nProvider({
    children,
    locale,
  }: {
    readonly children: React.ReactNode;
    readonly locale?: InkadeLocale | undefined;
  }): React.ReactElement {
    useEffect(() => {
      if (locale) {
        setInkadeLocale(locale);
      }
    }, [locale]);

    return React.createElement(I18nextProvider, { i18n: inkadeI18n }, children);
  };
}
