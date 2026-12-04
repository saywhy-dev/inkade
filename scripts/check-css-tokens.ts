import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");

const REQUIRED_INKADE_TOKENS = [
  "--destructive-foreground",
  "--destructive-text",
  "--info-text",
  "--success-text",
  "--warning-text",
  "--corner-shape",
] as const;

const REQUIRED_L1_LAYOUT_TOKENS = [
  "--inkade-header-h",
  "--inkade-subheader-h",
  "--inkade-tabstrip-h",
  "--inkade-mobile-nav-h",
  "--inkade-pad-pane",
  "--inkade-pad-row-x",
  "--inkade-pad-row-y",
  "--inkade-pad-block",
  "--inkade-measure-narrow",
  "--inkade-measure-default",
  "--inkade-measure-wide",
  "--inkade-board-lane-min",
  "--inkade-divider",
  "--inkade-divider-strong",
  "--z-raised",
  "--z-sticky",
  "--z-rail",
  "--z-nav",
  "--z-float-bar",
  "--z-graph-legend",
  "--z-overlay",
  "--z-modal",
  "--z-popup",
  "--z-toast",
  "--z-tooltip",
] as const;

/**
 * Control UI integration bridge vars allowed in control-ui.css (never L1 layout geometry or z-index).
 */
const ALLOWED_CONTROL_UI_BRIDGE_PREFIXES = [
  "--inkade-shadow-overlay",
  "--inkade-accent-",
  "--inkade-surface-",
] as const;

const TSX_SCAN_ROOTS = [
  "apps/web/src",
  "apps/clipper/src",
  "packages/editor/src",
  "packages/ui/src/primitives",
  "packages/ui/src/composites",
  "packages/ui/src/control-ui",
] as const;

function walkFiles(dir: string): string[] {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(rel));
    } else if (/\.(tsx?|css)$/.test(entry.name)) {
      results.push(rel);
    }
  }
  return results;
}

const errors: string[] = [];

// 1. Verify all registered non-inkade skins are imported in control-ui.css
const skinTsx = fs.readFileSync(path.join(ROOT, "packages/ui/src/control-ui/skin.tsx"), "utf8");
const skinIdsMatch = skinTsx.match(/export const INKADE_SKIN_IDS\s*=\s*\[([\s\S]*?)\]\s*as const/);
if (!skinIdsMatch) {
  errors.push("Could not parse INKADE_SKIN_IDS in packages/ui/src/control-ui/skin.tsx");
} else {
  const ids = [...skinIdsMatch[1]!.matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]!);
  const controlUiCss = fs.readFileSync(path.join(ROOT, "packages/ui/src/control-ui/control-ui.css"), "utf8");
  for (const id of ids) {
    if (id === "inkade") continue;
    if (!controlUiCss.includes(`skins/${id}/`)) {
      errors.push(`Skin "${id}" is registered in INKADE_SKIN_IDS but missing @import in control-ui.css`);
    }
  }
}

// 2. Verify inkade semantic bridges exist in both control-ui.css and control-ui-clipper.css
for (const cssPath of [
  "packages/ui/src/control-ui/control-ui.css",
  "packages/ui/src/control-ui/control-ui-clipper.css",
]) {
  const css = fs.readFileSync(path.join(ROOT, cssPath), "utf8");
  for (const token of REQUIRED_INKADE_TOKENS) {
    if (!css.includes(`${token}:`)) {
      errors.push(`${cssPath} is missing required bridge token declaration: ${token}`);
    }
  }
}

// 3. Forbid semantic *-foreground misuse on non-solid text/icons in app/editor/ui sources
const FORBIDDEN_RE = /\b(text-|hover:text-|var\(--)(destructive|info|success|warning)-foreground\b/;
for (const root of TSX_SCAN_ROOTS) {
  for (const file of walkFiles(root)) {
    const lines = fs.readFileSync(path.join(ROOT, file), "utf8").split("\n");
    lines.forEach((line, idx) => {
      if (FORBIDDEN_RE.test(line)) {
        errors.push(`${file}:${idx + 1} uses *-foreground for text/icon; use *-text instead`);
      }
    });
  }
}

// 4. Verify L1 framework layout/geometry/z-index tokens are declared in tokens.css
const tokensCss = fs.readFileSync(path.join(ROOT, "packages/ui/src/theme/tokens.css"), "utf8");
for (const token of REQUIRED_L1_LAYOUT_TOKENS) {
  if (!tokensCss.includes(`${token}:`)) {
    errors.push(
      `packages/ui/src/theme/tokens.css is missing required L1 layout token: ${token}`,
    );
  }
}

// 5. Forbid skin stylesheets from declaring/overriding --inkade-* or --z-* L1 tokens
const SKIN_L1_DECL_RE = /(--inkade-[a-z0-9-]+|--z-[a-z0-9-]+)\s*:/i;
for (const skinFile of walkFiles("packages/ui/src/vendor/skins")) {
  if (!skinFile.endsWith(".css")) continue;
  const lines = fs.readFileSync(path.join(ROOT, skinFile), "utf8").split("\n");
  lines.forEach((line, idx) => {
    const match = line.match(SKIN_L1_DECL_RE);
    if (match) {
      errors.push(
        `${skinFile}:${idx + 1} declares L1 token "${match[1]}"; skins must not override L1 --inkade-* / --z-* tokens (declare exclusively in packages/ui/src/theme/tokens.css)`,
      );
    }
  });
}

// 6. Forbid control-ui.css from shadowing L1 --inkade-* layout or --z-* tokens declared in tokens.css
const controlUiLines = fs
  .readFileSync(path.join(ROOT, "packages/ui/src/control-ui/control-ui.css"), "utf8")
  .split("\n");
controlUiLines.forEach((line, idx) => {
  const match = line.match(SKIN_L1_DECL_RE);
  if (!match) return;
  const tokenName = match[1]!;
  const isAllowedBridge = ALLOWED_CONTROL_UI_BRIDGE_PREFIXES.some((prefix) =>
    tokenName.startsWith(prefix),
  );
  if (!isAllowedBridge) {
    errors.push(
      `packages/ui/src/control-ui/control-ui.css:${idx + 1} shadows L1 token "${tokenName}"; keep L1 --inkade-* geometry and --z-* exclusively in packages/ui/src/theme/tokens.css`,
    );
  }
});

if (errors.length > 0) {
  console.error("CSS token & semantic hygiene check failed:\n" + errors.map((e) => `  - ${e}`).join("\n"));
  process.exit(1);
}

console.log(
  "check:css-tokens passed (skin imports, L1 --inkade-* lock, skin namespace isolation, inkade bridges, and *-text hygiene verified).",
);
