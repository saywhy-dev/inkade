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

export interface InkadeLocaleSwitchResult {
  /** Whether the locale was actually applied. Storage and <html lang> move only on success. */
  readonly ok: boolean;
  /** Another switch superseded this one; never surface this as a user-facing failure. */
  readonly stale?: boolean | undefined;
  readonly error?: unknown;
}

function createLocaleSwitchController(
  inkadeI18n: I18nInstance,
  loadLocaleBundle: CreateInkadeI18nRuntimeOptions["loadLocaleBundle"],
  fallbackLocale: () => InkadeLocale,
) {
  let localeSwitchSeq = 0;
  const pendingLoads = new Map<InkadeLocale, Promise<void>>();

  function loadLocaleOnce(locale: InkadeLocale): Promise<void> {
    if (inkadeI18n.hasResourceBundle(locale, "translation") || !loadLocaleBundle) {
      return Promise.resolve();
    }
    const existing = pendingLoads.get(locale);
    if (existing) return existing;
    const pending = loadLocaleBundle(locale, inkadeI18n)
      .then(() => {
        const bundle: unknown = inkadeI18n.getResourceBundle(locale, "translation");
        if (!bundle || typeof bundle !== "object" || Object.keys(bundle).length === 0) {
          throw new Error(`[inkade/i18n] locale bundle "${locale}" is empty or missing`);
        }
      })
      .finally(() => {
        pendingLoads.delete(locale);
      });
    pendingLoads.set(locale, pending);
    return pending;
  }

  function commitLocale(
    locale: InkadeLocale,
    forceNotify = false,
  ): Promise<InkadeLocaleSwitchResult> {
    syncDocumentLang(locale);
    writeStoredLocale(locale);
    if (
      forceNotify ||
      normalizeInkadeLocale(inkadeI18n.language) !== locale ||
      !inkadeI18n.hasResourceBundle(locale, "translation")
    ) {
      return Promise.resolve(inkadeI18n.changeLanguage(locale)).then(
        () => ({ ok: true }),
        (error: unknown) => ({ ok: false, error }),
      );
    }
    return Promise.resolve({ ok: true });
  }

  function switchLocale(locale: InkadeLocale): Promise<InkadeLocaleSwitchResult> {
    const seq = ++localeSwitchSeq;
    const hadBundle = inkadeI18n.hasResourceBundle(locale, "translation");
    if (hadBundle || !loadLocaleBundle) {
      return commitLocale(locale, false);
    }
    return loadLocaleOnce(locale).then(
      () => {
        if (seq !== localeSwitchSeq) return { ok: false, stale: true };
        return commitLocale(locale, !hadBundle);
      },
      (error: unknown) =>
        // A failed lazy load leaves i18next at the requested language even though rendering
        // falls back to the loaded catalog. Keep `i18n.language` consistent with that fallback.
        Promise.resolve(inkadeI18n.changeLanguage(fallbackLocale())).then(
          () => ({ ok: false, error }),
          () => ({ ok: false, error }),
        ),
    );
  }

  return { loadLocaleOnce, switchLocale };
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

  function renderedLocale(): InkadeLocale {
    const current = normalizeInkadeLocale(inkadeI18n.language);
    return inkadeI18n.hasResourceBundle(current, "translation") ? current : DEFAULT_LOCALE;
  }

  syncDocumentLang(renderedLocale());

  const { switchLocale } = createLocaleSwitchController(
    inkadeI18n,
    options.loadLocaleBundle,
    renderedLocale,
  );

  function initInkadeI18n(locale?: InkadeLocale): InkadeLocale {
    const target = locale ?? detectInitialLocale();
    if (
      normalizeInkadeLocale(inkadeI18n.language) !== target ||
      !inkadeI18n.hasResourceBundle(target, "translation")
    ) {
      // Fire-and-forget: switchLocale resolves with a result instead of rejecting, so a failed
      // lazy chunk never leaves an unhandled rejection behind.
      void switchLocale(target);
    }
    syncDocumentLang(renderedLocale());
    return target;
  }

  function getInkadeLocale(): InkadeLocale {
    return renderedLocale();
  }

  function setInkadeLocale(
    locale: InkadeLocale,
    onResult?: (result: InkadeLocaleSwitchResult) => void,
  ): void {
    // `switchLocale` resolves with a result instead of rejecting, so callers that ignore the
    // callback never leak an unhandled rejection. Explicit callers can react to a failed load.
    void switchLocale(locale).then(
      (result) => onResult?.(result),
      (error: unknown) => onResult?.({ ok: false, error }),
    );
  }

  /**
   * Guarantees `locale` (defaults to the detected/preferred locale) is available and switches to it.
   * Eager runtimes resolve on the next microtask; lazy runtimes await the catalog's dynamic import
   * first, so callers never observe untranslated keys after the promise settles. A failed lazy
   * load rejects cleanly and leaves the fallback locale, `<html lang>` and stored preference intact.
   */
  async function ensureInkadeLocaleLoaded(locale?: InkadeLocale): Promise<InkadeLocale> {
    const target = locale ?? detectInitialLocale();
    const result = await switchLocale(target);
    if (!result.ok && !result.stale) {
      throw result.error instanceof Error
        ? result.error
        : new Error(`[inkade/i18n] failed to load locale "${target}"`);
    }
    return getInkadeLocale();
  }

  const t: TFunction<"translation", undefined> = inkadeI18n.t.bind(inkadeI18n);
  const translationOptions = { i18n: inkadeI18n } as const;
  const useInkadeTranslation = () => useTranslation("translation", translationOptions);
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
  setInkadeLocale: (
    next: InkadeLocale,
    onResult?: (result: InkadeLocaleSwitchResult) => void,
  ) => void,
) {
  return function useInkadeLocale(): {
    readonly locale: InkadeLocale;
    readonly setLocale: (
      next: InkadeLocale,
      onResult?: (result: InkadeLocaleSwitchResult) => void,
    ) => void;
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

    const updateLocale = useCallback(
      (next: InkadeLocale, onResult?: (result: InkadeLocaleSwitchResult) => void) => {
        setInkadeLocale(next, onResult);
      },
      [],
    );

    return { locale, setLocale: updateLocale, locales: SUPPORTED_LOCALES };
  };
}

function createInkadeI18nProvider(
  inkadeI18n: I18nInstance,
  setInkadeLocale: (
    next: InkadeLocale,
    onResult?: (result: InkadeLocaleSwitchResult) => void,
  ) => void,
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
