import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Scanner } from "@tailwindcss/oxide";
import { compile } from "tailwindcss";
import { compileTailwindV4Css } from "../../../scripts/tailwind-v4-compiler.ts";
import { buildManifestForTarget, type ClipperBrowserTarget } from "./manifests.ts";

const rootDir = resolve(import.meta.dir, "..");
const workspaceRoot = resolve(rootDir, "../..");
const packagesUiDir = join(workspaceRoot, "packages/ui");
const distDir = join(rootDir, "dist");
const stageDir = join(rootDir, ".build-stage");
const iconsDir = join(rootDir, "assets/icons");
const isDev = process.argv.includes("--dev");

const rawPkg: unknown = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));
const version =
  typeof rawPkg === "object" &&
  rawPkg !== null &&
  "version" in rawPkg &&
  typeof rawPkg.version === "string"
    ? rawPkg.version
    : "0.1.0";

rmSync(stageDir, { recursive: true, force: true });
rmSync(distDir, { recursive: true, force: true });
mkdirSync(stageDir, { recursive: true });
mkdirSync(distDir, { recursive: true });

function compactInlineCssLiteral(source: string): string {
  return source.replace(/export const (PAGE_UI_[A-Z_]+_CSS)\s*=\s*`([\s\S]*?)`;/g, (_m, name: string, css: string) => {
    const compacted = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/[ \t]*\r?\n[ \t]*/g, " ")
      .replace(/\s*([{};,])\s*/g, "$1")
      .replace(/:\s+/g, ":")
      .trim();
    return `export const ${name} = ${JSON.stringify(compacted)};`;
  });
}

async function buildIifeScript(srcRel: string, outFilename: string): Promise<void> {
  const tmpOut = join(stageDir, "iife-tmp");
  rmSync(tmpOut, { recursive: true, force: true });
  mkdirSync(tmpOut, { recursive: true });
  const contentStylesDir = join(rootDir, "src/content/styles");

  const result = await Bun.build({
    entrypoints: [join(rootDir, srcRel)],
    outdir: tmpOut,
    target: "browser",
    format: "iife",
    splitting: false,
    sourcemap: isDev ? "inline" : "none",
    minify: !isDev,
    plugins: isDev
      ? []
      : [
          {
            name: "compact-content-inline-css",
            setup(build) {
              build.onLoad({ filter: /content[/\\]styles[/\\][^/\\]+\.ts$/ }, (args) => {
                if (!resolve(args.path).startsWith(contentStylesDir)) return undefined;
                return {
                  contents: compactInlineCssLiteral(readFileSync(args.path, "utf8")),
                  loader: "ts",
                };
              });
            },
          },
        ],
    define: {
      "process.env.NODE_ENV": JSON.stringify(isDev ? "development" : "production"),
    },
  });

  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error(`Failed to build classic IIFE script: ${srcRel}`);
  }

  const builtFiles = readdirSync(tmpOut).filter((name) => name.endsWith(".js"));
  if (builtFiles.length !== 1) {
    throw new Error(`Expected single IIFE output for ${srcRel}, got ${builtFiles.join(", ")}`);
  }

  renameSync(join(tmpOut, builtFiles[0]!), join(stageDir, outFilename));
}

async function buildBackgroundScript(): Promise<void> {
  const tmpOut = join(stageDir, "bg-tmp");
  rmSync(tmpOut, { recursive: true, force: true });
  mkdirSync(tmpOut, { recursive: true });

  const result = await Bun.build({
    entrypoints: [join(rootDir, "src/background/index.ts")],
    outdir: tmpOut,
    target: "browser",
    format: "esm",
    splitting: false,
    sourcemap: isDev ? "inline" : "none",
    minify: !isDev,
    plugins: [
      {
        // Service Workers have no `document`; force the worker-safe character entity table instead of index.dom.js
        name: "worker-safe-named-entities",
        setup(build) {
          build.onResolve({ filter: /^decode-named-character-reference$/ }, (args) => {
            const pkgJson = Bun.resolveSync(
              "decode-named-character-reference/package.json",
              args.importer,
            );
            return { path: join(dirname(pkgJson), "index.js") };
          });
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": JSON.stringify(isDev ? "development" : "production"),
    },
  });

  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error("Failed to build background script");
  }

  const builtFiles = readdirSync(tmpOut).filter((name) => name.endsWith(".js"));
  if (builtFiles.length !== 1) {
    throw new Error(`Expected single background.js output, got ${builtFiles.join(", ")}`);
  }
  renameSync(join(tmpOut, builtFiles[0]!), join(stageDir, "background.js"));
}

async function buildExtensionUiPages(): Promise<void> {
  const skinLoaderPath = join(packagesUiDir, "src/control-ui/skin-loader.ts");
  const result = await Bun.build({
    entrypoints: [
      join(rootDir, "src/ui/popup.tsx"),
      join(rootDir, "src/ui/sidepanel.tsx"),
      join(rootDir, "src/ui/options.tsx"),
    ],
    outdir: stageDir,
    target: "browser",
    format: "esm",
    splitting: true,
    sourcemap: isDev ? "inline" : "none",
    minify: !isDev,
    plugins: [
      {
        // Extension UI pages compile all 3 skins statically into `styles.css` via
        // `@inkade/ui/control-ui/all-skins.css`. Replace the Vite-oriented lazy CSS
        // loader with an eager no-op so Bun.build emits zero orphaned skin CSS/JS chunks.
        name: "clipper-static-skins",
        setup(build) {
          build.onLoad({ filter: /control-ui[/\\]skin-loader\.ts$/ }, (args) => {
            if (resolve(args.path) !== skinLoaderPath) return undefined;
            return {
              contents: [
                "export function isControlUiSkinLoaded() { return true; }",
                "export function loadControlUiSkinCss() { return Promise.resolve(); }",
                "export function preloadControlUiSkinCss() {}",
              ].join("\n"),
              loader: "js",
            };
          });
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": JSON.stringify(isDev ? "development" : "production"),
    },
  });

  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error("Failed to build extension UI pages");
  }
}

function toUnicodeEscape(codeUnit: number): string {
  return `\\u${codeUnit.toString(16).padStart(4, "0")}`;
}

/**
 * Escapes Unicode noncharacters (U+FDD0..U+FDEF, U+xxFFFE, U+xxFFFF) and lone surrogates
 * back into ASCII `\uXXXX` escapes. Bun.build unescapes `\uFFFF` inside regex template
 * literals (e.g., defuddle/full), which Chromium's strict C++ IsStringUTF8 rejects in
 * `chrome.scripting.executeScript` ("It isn't UTF-8 encoded.").
 */
function escapeChromeUnsafeCodePoints(source: string): string {
  const parts: string[] = [];
  let sliceStart = 0;

  for (let i = 0; i < source.length; ) {
    const cu = source.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < source.length) {
      const lo = source.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        const cp = 0x10000 + ((cu - 0xd800) << 10) + (lo - 0xdc00);
        if ((cp & 0xffff) >= 0xfffe) {
          parts.push(source.slice(sliceStart, i), toUnicodeEscape(cu), toUnicodeEscape(lo));
          sliceStart = i + 2;
        }
        i += 2;
        continue;
      }
    }

    if ((cu >= 0xd800 && cu <= 0xdfff) || (cu >= 0xfdd0 && cu <= 0xfdef) || cu >= 0xfffe) {
      parts.push(source.slice(sliceStart, i), toUnicodeEscape(cu));
      sliceStart = i + 1;
    }
    i += 1;
  }

  if (parts.length === 0) return source;
  parts.push(source.slice(sliceStart));
  return parts.join("");
}

async function buildClipperStyles(): Promise<void> {
  const inputPath = join(rootDir, "src/ui/styles.css");
  const inputCss = readFileSync(inputPath, "utf8");
  const { css } = await compileTailwindV4Css({
    deps: { compile, Scanner },
    css: inputCss,
    inputPath,
    rootDir,
    fallbackResolveFromDirs: [rootDir, packagesUiDir],
    aliases: {
      "@inkade/ui/styles.css": join(packagesUiDir, "src/theme/tokens.css"),
      "@inkade/ui/control-ui-clipper.css": join(
        packagesUiDir,
        "src/control-ui/control-ui-clipper.css",
      ),
      "@inkade/ui/control-ui/all-skins.css": join(
        packagesUiDir,
        "src/control-ui/all-skins.css",
      ),
      "tw-animate-css": join(packagesUiDir, "node_modules/tw-animate-css/dist/tw-animate.css"),
    },
  });

  writeFileSync(join(stageDir, "styles.css"), css, "utf8");
}

await buildIifeScript("src/content/loader.ts", "content-loader.js");
await buildIifeScript("src/content/extractor-entry.ts", "content-extractor.js");
await buildIifeScript("src/content/page-ui-entry.tsx", "content-page-ui.js");
await buildBackgroundScript();
await buildExtensionUiPages();
await buildClipperStyles();

for (const filename of readdirSync(stageDir)) {
  if (!filename.endsWith(".js")) continue;
  const abs = join(stageDir, filename);
  const original = readFileSync(abs, "utf8");
  const sanitized = escapeChromeUnsafeCodePoints(original);
  if (sanitized !== original) {
    writeFileSync(abs, sanitized, "utf8");
  }
}

// Clean temporary build helpers from stageDir before copying into target directories
rmSync(join(stageDir, "iife-tmp"), { recursive: true, force: true });
rmSync(join(stageDir, "bg-tmp"), { recursive: true, force: true });

for (const [srcRel, destRel] of [
  ["popup.html", "popup.html"],
  ["sidepanel.html", "sidepanel.html"],
  ["options.html", "options.html"],
] as const) {
  copyFileSync(join(rootDir, srcRel), join(stageDir, destRel));
}

if (existsSync(iconsDir)) {
  cpSync(iconsDir, join(stageDir, "icons"), { recursive: true });
  // `fs.cpSync` preserves source mtimes, which made copied extension icons look older than the
  // last source commit and tripped the artifact freshness gate (DEF-19). Stamped outputs must
  // carry their real build time, so normalize every copied icon here.
  const iconsBuildTime = new Date();
  for (const icon of readdirSync(join(stageDir, "icons"))) {
    utimesSync(join(stageDir, "icons", icon), iconsBuildTime, iconsBuildTime);
  }
}

const targets: readonly ClipperBrowserTarget[] = ["chrome", "firefox"];
for (const target of targets) {
  const targetDir = join(distDir, target);
  mkdirSync(targetDir, { recursive: true });
  cpSync(stageDir, targetDir, { recursive: true });
  const manifest = buildManifestForTarget(target, version);
  writeFileSync(join(targetDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

// Mirror chrome bundle into dist/ root for backwards-compatible unpacked loading
cpSync(join(distDir, "chrome"), distDir, { recursive: true });

rmSync(stageDir, { recursive: true, force: true });

console.log(`Built @inkade/clipper MV3 bundles into ${distDir}/{chrome,firefox} (minify=${!isDev})`);
