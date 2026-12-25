import type { HighlighterCore, LanguageRegistration } from "shiki/core";

type ShikiLangImporter = () => Promise<{ readonly default: LanguageRegistration[] }>;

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

export interface GardenHastRoot {
  readonly children: readonly { readonly type: string }[];
}

/**
 * Mirrors the language loader table in `packages/editor/src/core/shiki-highlighter.ts`
 * without importing `shiki` root barrel or `@shikijs/*` packages.
 */
const SHIKI_LANGUAGE_LOADERS: Readonly<Record<string, ShikiLangImporter>> = {
  astro: () => import("shiki/langs/astro.mjs"),
  bash: () => import("shiki/langs/bash.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  clojure: () => import("shiki/langs/clojure.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  dart: () => import("shiki/langs/dart.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  dockerfile: () => import("shiki/langs/dockerfile.mjs"),
  elixir: () => import("shiki/langs/elixir.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  haskell: () => import("shiki/langs/haskell.mjs"),
  hcl: () => import("shiki/langs/hcl.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  ini: () => import("shiki/langs/ini.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  latex: () => import("shiki/langs/latex.mjs"),
  less: () => import("shiki/langs/less.mjs"),
  lua: () => import("shiki/langs/lua.mjs"),
  makefile: () => import("shiki/langs/makefile.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  nginx: () => import("shiki/langs/nginx.mjs"),
  nix: () => import("shiki/langs/nix.mjs"),
  objectivec: () => import("shiki/langs/objective-c.mjs"),
  perl: () => import("shiki/langs/perl.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
  prisma: () => import("shiki/langs/prisma.mjs"),
  proto: () => import("shiki/langs/proto.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  r: () => import("shiki/langs/r.mjs"),
  regex: () => import("shiki/langs/regex.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  scala: () => import("shiki/langs/scala.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  wasm: () => import("shiki/langs/wasm.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  zig: () => import("shiki/langs/zig.mjs"),
};

const SHIKI_LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  text: "plaintext",
  txt: "plaintext",
  plain: "plaintext",
  plaintext: "plaintext",
  mermaid: "mermaid",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  python3: "python",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  shellscript: "bash",
  yml: "yaml",
  md: "markdown",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  h: "c",
  hpp: "cpp",
  cs: "csharp",
  "c#": "csharp",
  rs: "rust",
  rb: "ruby",
  kt: "kotlin",
  kts: "kotlin",
  objc: "objectivec",
  "objective-c": "objectivec",
  tex: "latex",
  docker: "dockerfile",
  gql: "graphql",
  make: "makefile",
  ps1: "powershell",
  pwsh: "powershell",
  svg: "xml",
  terraform: "hcl",
  tf: "hcl",
  protobuf: "proto",
  json5: "jsonc",
  clj: "clojure",
  ex: "elixir",
  exs: "elixir",
  hs: "haskell",
  pl: "perl",
  htm: "html",
};

const loadedLanguages = new Set<string>();
const inFlightLanguageLoads = new Map<string, Promise<boolean>>();

let highlighterInstance: HighlighterCore | null = null;
let highlighterPromise: Promise<HighlighterCore> | null = null;

/**
 * Resolves a fence language label or alias to a lazy-loadable Shiki grammar key,
 * returning `null` for plaintext, mermaid, or unsupported languages so callers keep
 * the plain `<pre><code>` markup without loading Shiki.
 */
export function resolveGardenShikiLanguage(rawLang: string | null | undefined): string | null {
  const cleaned = (rawLang ?? "").trim().toLowerCase();
  if (!cleaned) return null;
  const aliased = SHIKI_LANGUAGE_ALIASES[cleaned] ?? cleaned;
  if (aliased === "plaintext" || aliased === "mermaid") return null;
  return Object.hasOwn(SHIKI_LANGUAGE_LOADERS, aliased) ? aliased : null;
}

async function getShikiHighlighter(): Promise<HighlighterCore> {
  if (highlighterInstance) return highlighterInstance;
  if (!highlighterPromise) {
    highlighterPromise = (async () => {
      const [coreMod, engineMod, lightThemeMod, darkThemeMod] = await Promise.all([
        import("shiki/core"),
        import("shiki/engine/javascript"),
        import("shiki/themes/github-light.mjs"),
        import("shiki/themes/github-dark.mjs"),
      ]);
      const hl = await coreMod.createHighlighterCore({
        themes: [lightThemeMod.default, darkThemeMod.default],
        langs: [],
        engine: engineMod.createJavaScriptRegexEngine({ forgiving: true }),
      });
      highlighterInstance = hl;
      return hl;
    })().catch((err: unknown) => {
      highlighterPromise = null;
      throw err;
    });
  }
  return highlighterPromise;
}

async function ensureShikiLanguageLoaded(
  highlighter: HighlighterCore,
  canonical: string,
): Promise<boolean> {
  if (loadedLanguages.has(canonical)) return true;
  let pending = inFlightLanguageLoads.get(canonical);
  if (!pending) {
    const loader = SHIKI_LANGUAGE_LOADERS[canonical];
    if (!loader) return false;
    pending = loader()
      .then(async (mod) => {
        await highlighter.loadLanguage(mod.default);
        // Shiki v4.6.0 JS regex engine can mis-color the very first non-empty tokenization of a newly loaded grammar; warm it once so concurrent calls are deterministic.
        highlighter.codeToHast("const _ = 0;", {
          lang: canonical,
          themes: { light: "github-light", dark: "github-dark" },
        });
        loadedLanguages.add(canonical);
        return true;
      })
      .finally(() => {
        inFlightLanguageLoads.delete(canonical);
      });
    inFlightLanguageLoads.set(canonical, pending);
  }
  return pending;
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
  const canonical = resolveGardenShikiLanguage(rawLang);
  if (!canonical) return null;

  try {
    const highlighter = await getShikiHighlighter();
    const ready = await ensureShikiLanguageLoaded(highlighter, canonical);
    if (!ready) return null;
    return highlighter.codeToHast(codeText, {
      lang: canonical,
      themes: { light: "github-light", dark: "github-dark" },
    });
  } catch (err) {
    if (isRecoverableShikiError(err)) return null;
    throw err;
  }
}
