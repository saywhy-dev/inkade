import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildBundleGraph,
  normalizeBundleRel,
  parseStaticImportSpecifiers,
  parseStaticOnlyImportSpecifiers,
  reachableClosure,
} from "./bundle-graph.ts";
import {
  buildTargetBundleAttribution,
  formatTargetBundleAttribution,
  type TargetBundleAttribution,
} from "./bundle-attribution.ts";

export {
  buildBundleGraph,
  buildTargetBundleAttribution,
  formatTargetBundleAttribution,
  parseStaticImportSpecifiers,
  reachableClosure,
  type TargetBundleAttribution,
};

const rootDir = resolve(import.meta.dir, "..");
const distDir = join(rootDir, "dist");

const MAX_CONTENT_LOADER_BYTES = 15 * 1024;
const MAX_CONTENT_LOADER_HARD_BYTES = 64 * 1024;
/**
 * Injected page-UI budget: soft WARN at 650 KB, hard ceiling at 1024 KB; zod & heavy extractors
 * remain strictly banned via `FORBIDDEN_PAGE_UI_MARKERS`.
 */
const MAX_CONTENT_PAGE_UI_BYTES = 650 * 1024;
const MAX_CONTENT_PAGE_UI_HARD_BYTES = 1024 * 1024;
const MAX_BACKGROUND_BYTES = 1250 * 1024;
const MAX_BACKGROUND_HARD_BYTES = 2500 * 1024;
const FORBIDDEN_INJECTED_MARKERS = [
  "useVirtualizer",
  "virtual-core",
  "react-resizable-panels",
  "getPanelGroupElement",
  "diffArrays",
  "inkade-icon--lucide",
  "inkade-icon--phosphor",
  "cl100k_base",
  "tiptap-editor",
  "prosemirror-view",
] as const;
const FORBIDDEN_ZOD_MARKERS = [
  "ZodError",
  "_zod.def",
  "safeParseAsync",
] as const;
const FORBIDDEN_EXTENSION_PAGE_MARKERS = [
  "useVirtualizer",
  "virtual-core",
  "react-resizable-panels",
  "getPanelGroupElement",
  "diffArrays",
] as const;
const FORBIDDEN_PAGE_UI_MARKERS = [
  ...FORBIDDEN_INJECTED_MARKERS,
  "findMainContent",
  "standardizeContent",
  // zod must never return to the injected page UI via a `@inkade/core` barrel import.
  ...FORBIDDEN_ZOD_MARKERS,
] as const;
const FORBIDDEN_BACKGROUND_MARKERS = [
  ...FORBIDDEN_EXTENSION_PAGE_MARKERS,
  // Stage C3b: Clipper background worker stays strictly zero-Zod.
  ...FORBIDDEN_ZOD_MARKERS,
] as const;
const FORBIDDEN_EXTRACTOR_MARKERS = [
  ...FORBIDDEN_INJECTED_MARKERS,
  // Stage C3b: Content extractor stays strictly zero-Zod.
  ...FORBIDDEN_ZOD_MARKERS,
] as const;
const FORBIDDEN_UI_STATIC_PATH_MARKERS = [
  "prosemirror",
  "tiptap",
  "parseAndRenderSync",
  "findMainContent",
  "standardizeContent",
  "katex-display",
] as const;
const UI_CRITICAL_PATH_ENTRIES = ["popup.js", "sidepanel.js", "options.js"] as const;
const CLASSIC_CONTENT_SCRIPTS = [
  "content-loader.js",
  "content-extractor.js",
  "content-page-ui.js",
] as const;
const EXTENSION_PAGE_SCRIPTS = ["background.js", "popup.js", "sidepanel.js", "options.js"] as const;
const FULL_CONTROL_UI_STYLESHEET_REF = ["styles", "index.css"].join("/");
const STRICT_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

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
  browser_specific_settings?: {
    gecko?: {
      id?: string;
      strict_min_version?: string;
      data_collection_permissions?: { required?: string[] };
    };
  };
}

interface ModuleNode {
  readonly rel: string;
  readonly code: string;
  readonly bytes: number;
}

function assertCondition(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Bundle verification failed: ${message}`);
  }
}

function warnBudget(condition: boolean, message: string): void {
  if (!condition) {
    console.warn(`Bundle budget warning: ${message}`);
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
  new Bun.Transpiler({ loader: "js" }).transformSync(code);
  return statSync(filePath).size;
}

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

function selectModuleMarkers(rel: string): readonly string[] {
  if (rel === "content-page-ui.js") return FORBIDDEN_PAGE_UI_MARKERS;
  if (rel === "content-extractor.js") return FORBIDDEN_EXTRACTOR_MARKERS;
  if (rel === "content-loader.js") return FORBIDDEN_INJECTED_MARKERS;
  if (rel === "background.js") return FORBIDDEN_BACKGROUND_MARKERS;
  return FORBIDDEN_EXTENSION_PAGE_MARKERS;
}

function parseJsonRecord(raw: string, label: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assertCondition(
    parsed !== null && typeof parsed === "object" && !Array.isArray(parsed),
    `${label} must be a JSON object`,
  );
  return parsed as Record<string, unknown>;
}

function verifyManifestContract(
  targetName: string,
  targetDir: string,
  expectedVersion?: string,
): ManifestShape {
  const manifestPath = join(targetDir, "manifest.json");
  assertCondition(existsSync(manifestPath), `Missing manifest.json in ${targetDir}`);
  const manifest = parseJsonRecord(readFileSync(manifestPath, "utf8"), `${targetName}: manifest.json`) as ManifestShape;

  assertCondition(manifest.manifest_version === 3, `${targetName}: manifest_version must be 3`);
  assertCondition(Boolean(manifest.name && manifest.version), `${targetName}: missing name/version`);
  if (expectedVersion !== undefined) {
    assertCondition(
      manifest.version === expectedVersion,
      `${targetName}: manifest version ${String(manifest.version)} does not match package.json version ${expectedVersion}`,
    );
  }

  const suggestedKeyCount = Object.values(manifest.commands ?? {}).filter(
    (cmd) => cmd.suggested_key !== undefined,
  ).length;
  assertCondition(
    suggestedKeyCount <= 4,
    `${targetName}: Chrome MV3 allows at most 4 commands with suggested_key (got ${suggestedKeyCount})`,
  );

  if (targetName === "chrome" || targetName === "root") {
    assertCondition(Boolean(manifest.background?.service_worker), `${targetName}: missing background.service_worker`);
    assertCondition(!manifest.background?.scripts, `${targetName}: Chrome manifest must not include Firefox background.scripts`);
    assertCondition(!manifest.browser_specific_settings, `${targetName}: Chrome manifest must not include browser_specific_settings`);
    assertCondition(Boolean(manifest.side_panel?.default_path), `${targetName}: missing side_panel.default_path`);
  } else if (targetName === "firefox") {
    assertCondition(
      Array.isArray(manifest.background?.scripts) && manifest.background.scripts.length > 0,
      "firefox: missing background.scripts",
    );
    assertCondition(!manifest.background?.service_worker, "firefox: Firefox manifest must not include Chrome background.service_worker");
    assertCondition(!(manifest.permissions ?? []).includes("sidePanel"), "firefox: Firefox manifest must not request Chrome sidePanel permission");
    assertCondition(Boolean(manifest.sidebar_action?.default_panel), "firefox: missing sidebar_action.default_panel");
    const gecko = manifest.browser_specific_settings?.gecko;
    assertCondition(
      gecko?.id === "clipper@inkade.app",
      `firefox: browser_specific_settings.gecko.id must be "clipper@inkade.app" (got ${String(gecko?.id)})`,
    );
    const dataCollection = gecko?.data_collection_permissions;
    assertCondition(
      Array.isArray(dataCollection?.required) &&
        dataCollection.required.length === 1 &&
        dataCollection.required[0] === "none",
      'firefox: browser_specific_settings.gecko.data_collection_permissions.required must be ["none"]',
    );
  }
  return manifest;
}

function collectManifestAssetsAndRoots(
  targetName: string,
  targetDir: string,
  manifest: ManifestShape,
): Set<string> {
  const filesToCheck = new Set<string>();
  for (const iconPath of Object.values(manifest.icons ?? {})) filesToCheck.add(iconPath);
  for (const iconPath of Object.values(manifest.action?.default_icon ?? {})) filesToCheck.add(iconPath);
  if (manifest.action?.default_popup) filesToCheck.add(manifest.action.default_popup);
  if (manifest.options_ui?.page) filesToCheck.add(manifest.options_ui.page);
  if (manifest.side_panel?.default_path) filesToCheck.add(manifest.side_panel.default_path);
  if (manifest.sidebar_action?.default_panel) filesToCheck.add(manifest.sidebar_action.default_panel);
  if (manifest.background?.service_worker) filesToCheck.add(manifest.background.service_worker);
  for (const bgScript of manifest.background?.scripts ?? []) filesToCheck.add(bgScript);
  for (const cs of manifest.content_scripts ?? []) {
    for (const jsFile of cs.js ?? []) filesToCheck.add(jsFile);
  }

  const extensionPageRoots = new Set<string>();
  for (const rel of filesToCheck) {
    const abs = join(targetDir, rel);
    assertCondition(existsSync(abs), `${targetName}: missing manifest asset "${rel}"`);
    if (!rel.endsWith(".html")) continue;
    for (const htmlRef of extractHtmlScriptAndLinkRefs(abs)) {
      assertCondition(existsSync(join(targetDir, htmlRef)), `${targetName}: missing asset "${htmlRef}" referenced by ${rel}`);
      if (htmlRef.endsWith(".js")) extensionPageRoots.add(normalizeBundleRel(htmlRef));
    }
  }
  if (manifest.background?.service_worker) extensionPageRoots.add(manifest.background.service_worker);
  for (const bgScript of manifest.background?.scripts ?? []) extensionPageRoots.add(bgScript);
  return extensionPageRoots;
}

function verifyScriptBudgetsAndCss(
  targetName: string,
  targetDir: string,
): { readonly sizes: Record<string, number>; readonly stylesBytes: number } {
  const sizes: Record<string, number> = {};
  for (const csName of CLASSIC_CONTENT_SCRIPTS) {
    sizes[csName] = assertClassicScriptValid(join(targetDir, csName));
  }
  const loaderBytes = sizes["content-loader.js"] ?? 0;
  assertCondition(
    loaderBytes <= MAX_CONTENT_LOADER_HARD_BYTES,
    `${targetName}: content-loader.js (${(loaderBytes / 1024).toFixed(1)} KB) exceeds ${(
      MAX_CONTENT_LOADER_HARD_BYTES / 1024
    ).toFixed(0)} KB hard ceiling`,
  );
  warnBudget(
    loaderBytes <= MAX_CONTENT_LOADER_BYTES,
    `${targetName}: content-loader.js (${loaderBytes} B) exceeds ${MAX_CONTENT_LOADER_BYTES} B budget`,
  );
  const pageUiBytes = sizes["content-page-ui.js"] ?? 0;
  assertCondition(
    pageUiBytes <= MAX_CONTENT_PAGE_UI_HARD_BYTES,
    `${targetName}: content-page-ui.js (${(pageUiBytes / 1024).toFixed(1)} KB) exceeds ${(
      MAX_CONTENT_PAGE_UI_HARD_BYTES / 1024
    ).toFixed(0)} KB hard ceiling — refusing runaway bundle growth`,
  );
  warnBudget(
    pageUiBytes <= MAX_CONTENT_PAGE_UI_BYTES,
    `${targetName}: content-page-ui.js (${(pageUiBytes / 1024).toFixed(1)} KB) exceeds ${(
      MAX_CONTENT_PAGE_UI_BYTES / 1024
    ).toFixed(0)} KB budget — keep defuddle/tokenizers/editors/full i18n catalogs out of injected page UI`,
  );

  for (const pageScript of EXTENSION_PAGE_SCRIPTS) {
    const abs = join(targetDir, pageScript);
    assertCondition(existsSync(abs), `${targetName}: missing ${pageScript}`);
    sizes[pageScript] = statSync(abs).size;
  }
  const backgroundBytes = sizes["background.js"] ?? 0;
  assertCondition(
    backgroundBytes <= MAX_BACKGROUND_HARD_BYTES,
    `${targetName}: background.js (${(backgroundBytes / 1024).toFixed(1)} KB) exceeds ${(
      MAX_BACKGROUND_HARD_BYTES / 1024
    ).toFixed(0)} KB hard ceiling`,
  );
  warnBudget(
    backgroundBytes <= MAX_BACKGROUND_BYTES,
    `${targetName}: background.js (${(backgroundBytes / 1024).toFixed(1)} KB) exceeds ${(
      MAX_BACKGROUND_BYTES / 1024
    ).toFixed(0)} KB budget`,
  );

  const stylesPath = join(targetDir, "styles.css");
  assertCondition(existsSync(stylesPath), `${targetName}: missing styles.css`);
  const stylesCode = readFileSync(stylesPath, "utf8");
  const stylesBytes = statSync(stylesPath).size;
  sizes["styles.css"] = stylesBytes;
  assertNoForbiddenMarker(targetName, "styles.css", stylesCode, FORBIDDEN_EXTENSION_PAGE_MARKERS);
  return { sizes, stylesBytes };
}

function verifyModuleClosuresAndSafety(
  targetName: string,
  targetDir: string,
  extensionPageRoots: ReadonlySet<string>,
): {
  readonly moduleBytes: ReadonlyMap<string, number>;
  readonly graph: ReadonlyMap<string, readonly string[]>;
  readonly extensionClosure: ReadonlySet<string>;
} {
  const modules: ModuleNode[] = listTopLevelJs(targetDir).map((abs) => ({
    rel: relative(targetDir, abs).split("\\").join("/"),
    code: readFileSync(abs, "utf8"),
    bytes: statSync(abs).size,
  }));
  const codeByRel = new Map(modules.map((m) => [m.rel, m.code]));
  const moduleBytes = new Map(modules.map((m) => [m.rel, m.bytes]));
  const graph = buildBundleGraph(modules);

  for (const [rel, edges] of graph) {
    const missing = edges.filter((edge) => edge.endsWith("#missing"));
    assertCondition(
      missing.length === 0,
      `${targetName}/${rel} imports ${missing.map((e) => `"${e.replace("#missing", "")}"`).join(", ")} which is missing from the bundle`,
    );
  }
  for (const injectedRoot of CLASSIC_CONTENT_SCRIPTS) {
    const closure = reachableClosure(graph, injectedRoot);
    assertCondition(
      closure.size === 1,
      `${targetName}/${injectedRoot} reachable closure contains bundled chunks (${[...closure]
        .filter((rel) => rel !== injectedRoot)
        .join(", ")}) — injected scripts must be self-contained IIFE bundles`,
    );
  }

  const extensionClosure = new Set<string>();
  for (const extensionRoot of extensionPageRoots) {
    if (!graph.has(extensionRoot)) continue;
    for (const rel of reachableClosure(graph, extensionRoot)) extensionClosure.add(rel);
  }
  assertCondition(
    extensionClosure.size > 0,
    `${targetName}: no extension page/service-worker entry points found for closure verification`,
  );
  const violations = findMarkerViolations(targetName, extensionClosure, codeByRel, FORBIDDEN_EXTENSION_PAGE_MARKERS);
  assertCondition(violations.length === 0, violations.join("; "));

  const orphans = [...graph.keys()].filter(
    (rel) =>
      !extensionClosure.has(rel) &&
      !CLASSIC_CONTENT_SCRIPTS.includes(rel as (typeof CLASSIC_CONTENT_SCRIPTS)[number]),
  );
  assertCondition(
    orphans.length === 0,
    `${targetName}: unreachable chunk(s) not imported by any extension page or service worker: ${orphans.join(", ")}`,
  );

  for (const module of modules) {
    assertNoForbiddenMarker(targetName, module.rel, module.code, selectModuleMarkers(module.rel));
    assertChromeSafeUtf8Script(targetName, module.rel, join(targetDir, module.rel));
  }

  // Guard eager static UI critical paths against TipTap, LiquidJS, and defuddle regressions.
  const staticGraph = buildBundleGraph(modules, parseStaticOnlyImportSpecifiers);
  for (const uiEntry of UI_CRITICAL_PATH_ENTRIES) {
    if (!staticGraph.has(uiEntry)) continue;
    const staticClosure = reachableClosure(staticGraph, uiEntry);
    const staticViolations = findMarkerViolations(
      `${targetName}[static:${uiEntry}]`,
      staticClosure,
      codeByRel,
      FORBIDDEN_UI_STATIC_PATH_MARKERS,
    );
    assertCondition(staticViolations.length === 0, staticViolations.join("; "));
  }
  return { moduleBytes, graph, extensionClosure };
}

export function verifyTargetBundle(
  targetName: string,
  targetDir: string,
  expectedVersion?: string,
): TargetBundleAttribution {
  const manifest = verifyManifestContract(targetName, targetDir, expectedVersion);
  const extensionPageRoots = collectManifestAssetsAndRoots(targetName, targetDir, manifest);
  const { sizes, stylesBytes } = verifyScriptBudgetsAndCss(targetName, targetDir);
  const { moduleBytes, graph, extensionClosure } = verifyModuleClosuresAndSafety(
    targetName,
    targetDir,
    extensionPageRoots,
  );

  const attribution = buildTargetBundleAttribution({
    targetName,
    moduleBytes,
    stylesBytes,
    graph,
    classicScripts: CLASSIC_CONTENT_SCRIPTS,
    extensionPageRoots,
    extensionClosureSize: extensionClosure.size,
  });
  console.log(formatTargetBundleAttribution(attribution, sizes));
  return attribution;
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
      alarms: {
        create: () => {},
        clear: async () => true,
        get: async () => undefined,
        onAlarm: { addListener: () => {} },
      },
      contextMenus: { onClicked: { addListener: () => {} }, removeAll: async () => {}, create: () => {} },
      commands: { onCommand: { addListener: () => {} } },
    };
    await import(${JSON.stringify(pathToFileURL(bgPath).href)});
    if (onMsgCount === 0) throw new Error("background.js registered zero runtime.onMessage listeners");
  `;
  const proc = spawnSync(process.execPath, ["-e", probeScript], { encoding: "utf8" });
  assertCondition(
    proc.status === 0,
    `${targetName}: background.js failed Service Worker boot check (no window/document): ${
      proc.stderr || proc.stdout || `exit=${proc.status}`
    }`,
  );
}

function readClipperPackageVersion(): string {
  const manifest = parseJsonRecord(
    readFileSync(join(rootDir, "package.json"), "utf8"),
    "apps/clipper/package.json",
  );
  assertCondition(
    typeof manifest.version === "string" && /^\d+\.\d+\.\d+/.test(manifest.version),
    "apps/clipper/package.json must declare a valid version",
  );
  return manifest.version;
}

export function verifyClipperBundles(targetDistDir: string): void {
  const expectedVersion = readClipperPackageVersion();
  verifyTargetBundle("chrome", join(targetDistDir, "chrome"), expectedVersion);
  verifyTargetBundle("firefox", join(targetDistDir, "firefox"), expectedVersion);
  verifyTargetBundle("root", targetDistDir, expectedVersion);
  assertServiceWorkerBootsWithoutDom("chrome", join(targetDistDir, "chrome/background.js"));
}

if (import.meta.main) {
  verifyClipperBundles(distDir);
}
