import type { HighlighterCore, LanguageRegistration } from "shiki/core";

type ShikiLangImporter = () => Promise<{ readonly default: LanguageRegistration[] }>;

interface ShikiLanguageIndex {
  readonly loaders: Readonly<Record<string, ShikiLangImporter>>;
  readonly aliasToId: ReadonlyMap<string, string>;
}

function isRecoverableShikiError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { readonly code?: unknown }).code;
  return (
    code === "ERR_MODULE_NOT_FOUND" ||
    code === "MODULE_NOT_FOUND" ||
    code === "ENOENT" ||
    /Cannot find module|shiki/i.test(err.message)
  );
}

class StaleShikiGenerationError extends Error {
  constructor() {
    super("Shiki highlighter generation changed while loading");
    this.name = "StaleShikiGenerationError";
  }
}

export interface GardenHastRoot {
  readonly children: readonly { readonly type: string }[];
}

export interface ShikiLoaderTestState {
  readonly hasInstance: boolean;
  readonly hasPromise: boolean;
  readonly activeRenders: number;
  readonly instanceGeneration: number;
  readonly loadedLanguageCount: number;
  readonly inFlightLanguageLoadCount: number;
  readonly hasIdleTimer: boolean;
  readonly idleTtlMs: number;
}

export const DEFAULT_SHIKI_IDLE_TTL_MS = 5 * 60_000;

const SKIP_SHIKI_LANGUAGES = new Set(["", "text", "txt", "plain", "plaintext", "mermaid"]);

const loadedLanguages = new Set<string>();
const inFlightLanguageLoads = new Map<string, Promise<boolean>>();

let languageIndexPromise: Promise<ShikiLanguageIndex> | null = null;
let highlighterInstance: HighlighterCore | null = null;
let highlighterPromise: Promise<HighlighterCore> | null = null;
let activeRenders = 0;
let instanceGeneration = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let idleTtlMs = DEFAULT_SHIKI_IDLE_TTL_MS;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function disposeHighlighterInstance(): void {
  const old = highlighterInstance;
  instanceGeneration += 1;
  highlighterInstance = null;
  highlighterPromise = null;
  loadedLanguages.clear();
  inFlightLanguageLoads.clear();
  if (!old) return;
  try {
    old.dispose();
  } catch {
    // Best-effort cleanup: the instance is already detached from module state.
  }
}

function scheduleIdleDispose(): void {
  clearIdleTimer();
  if (activeRenders !== 0 || !highlighterInstance) return;
  const timer = setTimeout(() => {
    idleTimer = null;
    if (activeRenders !== 0) return;
    disposeHighlighterInstance();
  }, idleTtlMs);
  timer.unref?.();
  idleTimer = timer;
}

async function getShikiLanguageIndex(): Promise<ShikiLanguageIndex> {
  if (!languageIndexPromise) {
    const pending = import("shiki/langs")
      .then(({ bundledLanguages, bundledLanguagesInfo }) => {
        const aliasToId = new Map<string, string>();
        for (const info of bundledLanguagesInfo) {
          aliasToId.set(info.id.toLowerCase(), info.id);
          for (const alias of info.aliases ?? []) {
            aliasToId.set(alias.toLowerCase(), info.id);
          }
        }
        return {
          loaders: bundledLanguages,
          aliasToId,
        };
      })
      .catch((err: unknown) => {
        if (languageIndexPromise === pending) languageIndexPromise = null;
        throw err;
      });
    languageIndexPromise = pending;
  }
  return languageIndexPromise;
}

/**
 * Resolves a fence language label or official Shiki alias to its canonical language id,
 * returning `null` for plaintext/mermaid (without loading Shiki) or unknown languages.
 */
async function resolveGardenShikiLanguage(
  rawLang: string | null | undefined,
): Promise<string | null> {
  const cleaned = (rawLang ?? "").trim().toLowerCase();
  if (SKIP_SHIKI_LANGUAGES.has(cleaned)) return null;
  const index = await getShikiLanguageIndex();
  return index.aliasToId.get(cleaned) ?? null;
}

async function getShikiHighlighter(): Promise<HighlighterCore> {
  if (highlighterInstance) return highlighterInstance;
  const gen = instanceGeneration;
  let pending = highlighterPromise;
  if (!pending) {
    pending = (async () => {
      const [coreMod, engineMod, lightThemeMod, darkThemeMod] = await Promise.all([
        import("shiki/core"),
        import("shiki/engine/javascript"),
        import("shiki/themes/github-light.mjs"),
        import("shiki/themes/github-dark.mjs"),
      ]);
      if (gen !== instanceGeneration) throw new StaleShikiGenerationError();
      const hl = await coreMod.createHighlighterCore({
        themes: [lightThemeMod.default, darkThemeMod.default],
        langs: [],
        engine: engineMod.createJavaScriptRegexEngine({ forgiving: true }),
      });
      if (gen !== instanceGeneration) {
        hl.dispose();
        throw new StaleShikiGenerationError();
      }
      highlighterInstance = hl;
      return hl;
    })();
    highlighterPromise = pending;
    pending.catch(() => {
      if (highlighterPromise === pending) highlighterPromise = null;
    });
  }
  const hl = await pending;
  if (gen !== instanceGeneration) throw new StaleShikiGenerationError();
  return hl;
}

async function ensureShikiLanguageLoaded(
  highlighter: HighlighterCore,
  canonical: string,
): Promise<boolean> {
  const gen = instanceGeneration;
  if (highlighter !== highlighterInstance) return false;
  if (loadedLanguages.has(canonical)) return true;
  let pending = inFlightLanguageLoads.get(canonical);
  if (!pending) {
    const index = await getShikiLanguageIndex();
    if (gen !== instanceGeneration || highlighter !== highlighterInstance) return false;
    if (loadedLanguages.has(canonical)) return true;
    pending = inFlightLanguageLoads.get(canonical);
    if (!pending) {
      const loader = index.loaders[canonical];
      if (!loader) return false;
      const loadPromise = loader()
        .then(async (mod) => {
          if (gen !== instanceGeneration || highlighter !== highlighterInstance) return false;
          await highlighter.loadLanguage(mod.default);
          if (gen !== instanceGeneration || highlighter !== highlighterInstance) return false;
          // Shiki v4.6.0 JS regex engine can mis-color the very first non-empty tokenization of a newly loaded grammar; warm it once so concurrent calls are deterministic.
          highlighter.codeToHast("const _ = 0;", {
            lang: canonical,
            themes: { light: "github-light", dark: "github-dark" },
          });
          if (gen !== instanceGeneration || highlighter !== highlighterInstance) return false;
          loadedLanguages.add(canonical);
          return true;
        })
        .finally(() => {
          if (inFlightLanguageLoads.get(canonical) === loadPromise) {
            inFlightLanguageLoads.delete(canonical);
          }
        });
      inFlightLanguageLoads.set(canonical, loadPromise);
      pending = loadPromise;
    }
  }
  const ready = await pending;
  if (gen !== instanceGeneration || highlighter !== highlighterInstance) return false;
  return ready;
}

/**
 * Lazily initializes a singleton `shiki/core` JS-regex highlighter and highlights a code block
 * into dual-theme HAST. Returns `null` for unsupported languages or load/highlight failures so
 * callers fall back cleanly to plain `<pre><code>`.
 */
export async function highlightGardenCodeToHast(
  codeText: string,
  rawLang: string | null | undefined,
): Promise<GardenHastRoot | null> {
  let canonical: string | null;
  try {
    canonical = await resolveGardenShikiLanguage(rawLang);
  } catch (err) {
    if (isRecoverableShikiError(err)) return null;
    throw err;
  }
  if (!canonical) return null;

  activeRenders += 1;
  clearIdleTimer();
  try {
    const highlighter = await getShikiHighlighter();
    const ready = await ensureShikiLanguageLoaded(highlighter, canonical);
    if (!ready || highlighter !== highlighterInstance) return null;
    return highlighter.codeToHast(codeText, {
      lang: canonical,
      themes: { light: "github-light", dark: "github-dark" },
    });
  } catch (err) {
    if (err instanceof StaleShikiGenerationError) return null;
    if (isRecoverableShikiError(err)) return null;
    throw err;
  } finally {
    activeRenders -= 1;
    if (activeRenders === 0 && highlighterInstance) {
      scheduleIdleDispose();
    }
  }
}

export function setShikiIdleTtlMsForTests(ms: number): void {
  idleTtlMs = ms;
}

export function disposeGardenShikiForTests(): void {
  clearIdleTimer();
  disposeHighlighterInstance();
}

export function getShikiLoaderStateForTests(): ShikiLoaderTestState {
  return {
    hasInstance: highlighterInstance !== null,
    hasPromise: highlighterPromise !== null,
    activeRenders,
    instanceGeneration,
    loadedLanguageCount: loadedLanguages.size,
    inFlightLanguageLoadCount: inFlightLanguageLoads.size,
    hasIdleTimer: idleTimer !== null,
    idleTtlMs,
  };
}
