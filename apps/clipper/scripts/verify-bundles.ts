import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const rootDir = resolve(import.meta.dir, "..");
const distDir = join(rootDir, "dist");

const MAX_CONTENT_LOADER_BYTES = 15 * 1024;
/**
 * Injected page-UI budget.
 *
 * Measured after the W2-C runtime split (2024 audit baseline 1,432.7 KB → 948.2 KB):
 *   react-dom 202.1 KB + zod 383.8 KB + scoped i18n (clipper+common, both locales) 85.9 KB +
 *   injected overlay UI/CSS 117.9 KB + 24-glyph icon subset 15.7 KB + react/i18next 56.9 KB +
 *   DOMPurify 32.5 KB + turndown 10.9 KB + misc ≈ 43 KB
 *
 * The remaining zod payload (~384 KB, 40% of the bundle) cannot be removed from this surface
 * without a zod-free `@inkade/core` entry point: every runtime import from the `@inkade/core`
 * barrel (ids/hosts/preferences/normalizers/types) evaluates `z.*` schema constructors at module
 * init, so the whole zod runtime is retained. Track that follow-up in `packages/core`.
 */
const MAX_CONTENT_PAGE_UI_BYTES = 1000 * 1024;
const MAX_BACKGROUND_BYTES = 1250 * 1024;
// Runtime Split guardrail:
// - Injected third-party webpage scripts (content-loader.js, content-page-ui.js) stay strictly
//   lean and isolated from heavy extractors, tokenizers, editors, and lazy icon packs.
// - Extension-owned local UI pages (popup/sidepanel/options) share @inkade/ui (all 10 skins +
//   5 lazy icon packs) and tree-shaken @inkade/editor/{composer,render,template} via ESM splitting.
const FORBIDDEN_INJECTED_MARKERS = [
  "useVirtualizer",
  "virtual-core",
  "react-resizable-panels",
  "getPanelGroupElement",
  "diffArrays",
  "inkade-icon--lucide",
  "inkade-icon--phosphor",
  "inkade-icon--pixel",
  "PixelBoldGlyph",
  "cl100k_base",
  "tiptap-editor",
  "prosemirror-view",
] as const;
const FORBIDDEN_PAGE_UI_MARKERS = [
  ...FORBIDDEN_INJECTED_MARKERS,
  "findMainContent",
  "standardizeContent",
] as const;
const FORBIDDEN_EXTENSION_PAGE_MARKERS = [
  "useVirtualizer",
  "virtual-core",
  "react-resizable-panels",
  "getPanelGroupElement",
  "diffArrays",
] as const;
const CLASSIC_CONTENT_SCRIPTS = [
  "content-loader.js",
  "content-extractor.js",
  "content-page-ui.js",
] as const;
const FULL_CONTROL_UI_STYLESHEET_REF = ["styles", "index.css"].join("/");

interface ManifestShape {
  manifest_version?: number;
  name?: string;
  version?: string;
  permissions?: string[];
  icons?: Record<string, string>;
  action?: { default_popup?: string; default_icon?: Record<string, string> };
  options_ui?: { page?: string };
  side_panel?: { default_path?: string };
  sidebar_action?: { default_panel?: string; default_icon?: Record<string, string> };
  background?: { service_worker?: string; scripts?: string[]; type?: string };
  content_scripts?: Array<{ js?: string[] }>;
  commands?: Record<string, { suggested_key?: unknown }>;
  browser_specific_settings?: unknown;
}

interface ModuleNode {
  readonly rel: string;
  readonly code: string;
}

/**
 * Extracts every statically reachable relative module specifier from a built bundle.
 *
 * Deliberately over-approximates (side-effect imports, `export … from`, and dynamic `import()`
 * are all treated as edges) so a heavy dependency can never escape verification by hiding behind
 * a bundler-generated `chunk-*.js` indirection.
 */
export function parseStaticImportSpecifiers(code: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /from\s*["']([^"']+)["']/g,
    /import\s*\(\s*["']([^"']+)["']\s*\)/g,
    /import\s*["']([^"']+)["']/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      const specifier = match[1];
      if (!specifier) continue;
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) continue;
      if (!specifier.endsWith(".js")) continue;
      found.add(specifier);
    }
  }
  return [...found].sort();
}

function normalizeRel(rel: string): string {
  const parts: string[] = [];
  for (const segment of rel.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.join("/");
}

/** Builds the module graph of a built target directory, keyed by target-relative path. */
export function buildBundleGraph(modules: readonly ModuleNode[]): Map<string, readonly string[]> {
  const known = new Set(modules.map((module) => module.rel));
  const graph = new Map<string, readonly string[]>();
  for (const module of modules) {
    const edges: string[] = [];
    for (const specifier of parseStaticImportSpecifiers(module.code)) {
      const resolvedRel = normalizeRel(join(module.rel, "..", specifier));
      // A specifier that does not resolve inside the bundle is a hard failure, not an ignored edge.
      edges.push(known.has(resolvedRel) ? resolvedRel : `${resolvedRel}#missing`);
    }
    graph.set(module.rel, edges);
  }
  return graph;
}

/** Transitive closure of `root` over the module graph (root included). */
export function reachableClosure(
  graph: ReadonlyMap<string, readonly string[]>,
  root: string,
): Set<string> {
  const seen = new Set<string>();
  const queue = [root];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of graph.get(current) ?? []) {
      if (!seen.has(next)) queue.push(next);
    }
  }
  return seen;
}

function assertCondition(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Bundle verification failed: ${message}`);
  }
}

function assertClassicScriptValid(filePath: string): number {
  assertCondition(existsSync(filePath), `Missing classic script: ${filePath}`);
  const code = readFileSync(filePath, "utf8");
  assertCondition(code.trim().length > 0, `Empty classic script: ${filePath}`);
  assertCondition(
    !/^\s*export\b/m.test(code) && !/\bexport\s*\{[^}]*\}\s*;?\s*$/m.test(code),
    `Top-level export leaked into classic content script: ${filePath}`,
  );
  assertCondition(
    !/^\s*import\s+[\w*{]/m.test(code),
    `Top-level static import leaked into classic content script: ${filePath}`,
  );
  assertCondition(
    parseStaticImportSpecifiers(code).length === 0,
    `Classic content script ${filePath} statically imports another module (injected scripts must be self-contained)`,
  );

  // Validate classic non-module JS parseability without executing or invoking eval/Function
  new Bun.Transpiler({ loader: "js" }).transformSync(code);
  return statSync(filePath).size;
}

const STRICT_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

function assertChromeSafeUtf8Script(targetName: string, filename: string, filePath: string): void {
  const bytes = readFileSync(filePath);
  let text: string;
  try {
    text = STRICT_UTF8_DECODER.decode(bytes);
  } catch (error) {
    throw new Error(
      `Bundle verification failed: ${targetName}/${filename} is not strict UTF-8: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  for (let i = 0; i < text.length; ) {
    const cu = text.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < text.length) {
      const lo = text.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        const cp = 0x10000 + ((cu - 0xd800) << 10) + (lo - 0xdc00);
        assertCondition(
          (cp & 0xffff) < 0xfffe,
          `${targetName}/${filename} contains Chrome-rejected Unicode noncharacter U+${cp
            .toString(16)
            .toUpperCase()} at index ${i}`,
        );
        i += 2;
        continue;
      }
    }
    assertCondition(
      !(cu >= 0xd800 && cu <= 0xdfff),
      `${targetName}/${filename} contains lone UTF-16 surrogate 0x${cu.toString(16).toUpperCase()} at index ${i}`,
    );
    assertCondition(
      !((cu >= 0xfdd0 && cu <= 0xfdef) || cu >= 0xfffe),
      `${targetName}/${filename} contains Chrome-rejected Unicode noncharacter U+${cu
        .toString(16)
        .toUpperCase()} at index ${i}`,
    );
    i += 1;
  }
}

function extractHtmlScriptAndLinkRefs(htmlPath: string): string[] {
  const html = readFileSync(htmlPath, "utf8");
  const refs: string[] = [];
  for (const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
    const ref = match[1];
    if (ref && !ref.startsWith("http://") && !ref.startsWith("https://")) {
      refs.push(ref);
    }
  }
  return refs;
}

function listTopLevelJs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => join(dir, entry.name));
}

function assertNoForbiddenMarker(
  targetName: string,
  label: string,
  code: string,
  markers: readonly string[],
): void {
  for (const marker of markers) {
    assertCondition(
      !code.includes(marker),
      `${targetName}/${label} contains forbidden heavy dependency marker "${marker}"`,
    );
  }
  assertCondition(
    !code.includes(FULL_CONTROL_UI_STYLESHEET_REF),
    `${targetName}/${label} references the full Control UI stylesheet`,
  );
}

/** Marks every module in `closure` that carries a forbidden marker. */
export function findMarkerViolations(
  targetName: string,
  closure: ReadonlySet<string>,
  codeByRel: ReadonlyMap<string, string>,
  markers: readonly string[],
): string[] {
  const violations: string[] = [];
  for (const rel of closure) {
    const code = codeByRel.get(rel);
    if (code === undefined) continue;
    for (const marker of markers) {
      if (code.includes(marker)) {
        violations.push(`${targetName}/${rel} contains forbidden heavy dependency marker "${marker}"`);
      }
    }
  }
  return violations;
}

export function verifyTargetBundle(targetName: string, targetDir: string): void {
  const manifestPath = join(targetDir, "manifest.json");
  assertCondition(existsSync(manifestPath), `Missing manifest.json in ${targetDir}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as ManifestShape;

  assertCondition(manifest.manifest_version === 3, `${targetName}: manifest_version must be 3`);
  assertCondition(Boolean(manifest.name && manifest.version), `${targetName}: missing name/version`);

  const suggestedKeyCount = Object.values(manifest.commands ?? {}).filter(
    (cmd) => cmd.suggested_key !== undefined,
  ).length;
  assertCondition(
    suggestedKeyCount <= 4,
    `${targetName}: Chrome MV3 allows at most 4 commands with suggested_key (got ${suggestedKeyCount})`,
  );

  if (targetName === "chrome" || targetName === "root") {
    assertCondition(
      Boolean(manifest.background?.service_worker),
      `${targetName}: missing background.service_worker`,
    );
    assertCondition(
      !manifest.background?.scripts,
      `${targetName}: Chrome manifest must not include Firefox background.scripts`,
    );
    assertCondition(
      !manifest.browser_specific_settings,
      `${targetName}: Chrome manifest must not include browser_specific_settings`,
    );
    assertCondition(
      Boolean(manifest.side_panel?.default_path),
      `${targetName}: missing side_panel.default_path`,
    );
  } else if (targetName === "firefox") {
    assertCondition(
      Array.isArray(manifest.background?.scripts) && manifest.background.scripts.length > 0,
      "firefox: missing background.scripts",
    );
    assertCondition(
      !manifest.background?.service_worker,
      "firefox: Firefox manifest must not include Chrome background.service_worker",
    );
    assertCondition(
      !(manifest.permissions ?? []).includes("sidePanel"),
      "firefox: Firefox manifest must not request Chrome sidePanel permission",
    );
    assertCondition(
      Boolean(manifest.sidebar_action?.default_panel),
      "firefox: missing sidebar_action.default_panel",
    );
  }

  // Check referenced files exist
  const filesToCheck = new Set<string>();
  for (const iconPath of Object.values(manifest.icons ?? {})) filesToCheck.add(iconPath);
  for (const iconPath of Object.values(manifest.action?.default_icon ?? {})) {
    filesToCheck.add(iconPath);
  }
  if (manifest.action?.default_popup) filesToCheck.add(manifest.action.default_popup);
  if (manifest.options_ui?.page) filesToCheck.add(manifest.options_ui.page);
  if (manifest.side_panel?.default_path) filesToCheck.add(manifest.side_panel.default_path);
  if (manifest.sidebar_action?.default_panel) {
    filesToCheck.add(manifest.sidebar_action.default_panel);
  }
  if (manifest.background?.service_worker) filesToCheck.add(manifest.background.service_worker);
  for (const bgScript of manifest.background?.scripts ?? []) filesToCheck.add(bgScript);
  for (const cs of manifest.content_scripts ?? []) {
    for (const jsFile of cs.js ?? []) filesToCheck.add(jsFile);
  }

  const extensionPageRoots = new Set<string>();
  for (const rel of filesToCheck) {
    const abs = join(targetDir, rel);
    assertCondition(existsSync(abs), `${targetName}: missing manifest asset "${rel}"`);
    if (rel.endsWith(".html")) {
      for (const htmlRef of extractHtmlScriptAndLinkRefs(abs)) {
        assertCondition(
          existsSync(join(targetDir, htmlRef)),
          `${targetName}: missing asset "${htmlRef}" referenced by ${rel}`,
        );
        if (htmlRef.endsWith(".js")) extensionPageRoots.add(normalizeRel(htmlRef));
      }
    }
  }
  if (manifest.background?.service_worker) {
    extensionPageRoots.add(manifest.background.service_worker);
  }
  for (const bgScript of manifest.background?.scripts ?? []) extensionPageRoots.add(bgScript);

  const sizes: Record<string, number> = {};
  for (const csName of CLASSIC_CONTENT_SCRIPTS) {
    sizes[csName] = assertClassicScriptValid(join(targetDir, csName));
  }
  const loaderBytes = sizes["content-loader.js"] ?? 0;
  assertCondition(
    loaderBytes <= MAX_CONTENT_LOADER_BYTES,
    `${targetName}: content-loader.js (${loaderBytes} B) exceeds ${MAX_CONTENT_LOADER_BYTES} B budget`,
  );
  const pageUiBytes = sizes["content-page-ui.js"] ?? 0;
  assertCondition(
    pageUiBytes <= MAX_CONTENT_PAGE_UI_BYTES,
    `${targetName}: content-page-ui.js (${(pageUiBytes / 1024).toFixed(1)} KB) exceeds ${(
      MAX_CONTENT_PAGE_UI_BYTES / 1024
    ).toFixed(0)} KB budget — keep defuddle/tokenizers/editors/full i18n catalogs out of injected page UI`,
  );

  for (const pageScript of ["background.js", "popup.js", "sidepanel.js", "options.js"] as const) {
    const abs = join(targetDir, pageScript);
    assertCondition(existsSync(abs), `${targetName}: missing ${pageScript}`);
    sizes[pageScript] = statSync(abs).size;
  }
  const backgroundBytes = sizes["background.js"] ?? 0;
  assertCondition(
    backgroundBytes <= MAX_BACKGROUND_BYTES,
    `${targetName}: background.js (${(backgroundBytes / 1024).toFixed(1)} KB) exceeds ${(
      MAX_BACKGROUND_BYTES / 1024
    ).toFixed(0)} KB budget`,
  );

  const stylesPath = join(targetDir, "styles.css");
  assertCondition(existsSync(stylesPath), `${targetName}: missing styles.css`);
  const stylesCode = readFileSync(stylesPath, "utf8");
  sizes["styles.css"] = statSync(stylesPath).size;
  assertNoForbiddenMarker(targetName, "styles.css", stylesCode, FORBIDDEN_EXTENSION_PAGE_MARKERS);

  // ---- Reachable-closure verification -------------------------------------------------------
  // Every `.js` in the target is a graph node, so a banned dependency can no longer escape the
  // filename-based classification by hiding inside a bundler-generated `chunk-*.js`.
  const jsFiles = listTopLevelJs(targetDir);
  const modules: ModuleNode[] = jsFiles.map((abs) => ({
    rel: relative(targetDir, abs).split("\\").join("/"),
    code: readFileSync(abs, "utf8"),
  }));
  const codeByRel = new Map(modules.map((module) => [module.rel, module.code]));
  const graph = buildBundleGraph(modules);

  for (const [rel, edges] of graph) {
    const missing = edges.filter((edge) => edge.endsWith("#missing"));
    assertCondition(
      missing.length === 0,
      `${targetName}/${rel} imports ${missing
        .map((edge) => `"${edge.replace("#missing", "")}"`)
        .join(", ")} which is missing from the bundle`,
    );
  }

  // Injected classic scripts must stay self-contained: an import would let weight leak in.
  for (const injectedRoot of CLASSIC_CONTENT_SCRIPTS) {
    const closure = reachableClosure(graph, injectedRoot);
    assertCondition(
      closure.size === 1,
      `${targetName}/${injectedRoot} reachable closure contains bundled chunks (${[...closure]
        .filter((rel) => rel !== injectedRoot)
        .join(", ")}) — injected scripts must be self-contained IIFE bundles`,
    );
  }

  // Extension pages and the service worker share lazily split chunks: verify the whole closure.
  const extensionClosure = new Set<string>();
  for (const extensionRoot of extensionPageRoots) {
    if (!graph.has(extensionRoot)) continue;
    for (const rel of reachableClosure(graph, extensionRoot)) extensionClosure.add(rel);
  }
  assertCondition(
    extensionClosure.size > 0,
    `${targetName}: no extension page/service-worker entry points found for closure verification`,
  );
  const extensionViolations = findMarkerViolations(
    targetName,
    extensionClosure,
    codeByRel,
    FORBIDDEN_EXTENSION_PAGE_MARKERS,
  );
  assertCondition(
    extensionViolations.length === 0,
    extensionViolations.join("; "),
  );

  // Any chunk nobody reaches is either dead weight or a smuggling route; fail on both.
  const orphans = [...graph.keys()].filter(
    (rel) =>
      !extensionClosure.has(rel) &&
      !CLASSIC_CONTENT_SCRIPTS.includes(rel as (typeof CLASSIC_CONTENT_SCRIPTS)[number]),
  );
  assertCondition(
    orphans.length === 0,
    `${targetName}: unreachable chunk(s) not imported by any extension page or service worker: ${orphans.join(
      ", ",
    )}`,
  );

  // Per-file marker + UTF-8 sweep stays as defense in depth.
  for (const module of modules) {
    const markers =
      module.rel === "content-page-ui.js"
        ? FORBIDDEN_PAGE_UI_MARKERS
        : module.rel === "content-loader.js" || module.rel === "content-extractor.js"
          ? FORBIDDEN_INJECTED_MARKERS
          : FORBIDDEN_EXTENSION_PAGE_MARKERS;
    assertNoForbiddenMarker(targetName, module.rel, module.code, markers);
    assertChromeSafeUtf8Script(targetName, module.rel, join(targetDir, module.rel));
  }

  console.log(
    `[verify] ${targetName}: OK (${Object.entries(sizes)
      .map(([k, v]) => `${k}=${(v / 1024).toFixed(1)}KB`)
      .join(", ")}; closure=${modules.length} modules / ${extensionClosure.size} extension-page)`,
  );
}

function assertServiceWorkerBootsWithoutDom(targetName: string, bgPath: string): void {
  const probeScript = `
    let onMsgCount = 0;
    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => { onMsgCount++; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
      },
      storage: { onChanged: { addListener: () => {} } },
      contextMenus: { onClicked: { addListener: () => {} }, removeAll: async () => {}, create: () => {} },
      commands: { onCommand: { addListener: () => {} } },
    };
    await import(${JSON.stringify(pathToFileURL(bgPath).href)});
    if (onMsgCount === 0) throw new Error("background.js registered zero runtime.onMessage listeners");
  `;
  const proc = spawnSync(process.execPath, ["-e", probeScript], {
    encoding: "utf8",
  });
  assertCondition(
    proc.status === 0,
    `${targetName}: background.js failed Service Worker boot check (no window/document): ${
      proc.stderr || proc.stdout || `exit=${proc.status}`
    }`,
  );
}

export function verifyClipperBundles(targetDistDir: string): void {
  verifyTargetBundle("chrome", join(targetDistDir, "chrome"));
  verifyTargetBundle("firefox", join(targetDistDir, "firefox"));
  verifyTargetBundle("root", targetDistDir);
  assertServiceWorkerBootsWithoutDom("chrome", join(targetDistDir, "chrome/background.js"));
}

if (import.meta.main) {
  verifyClipperBundles(distDir);
}
