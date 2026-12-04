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

if (errors.length > 0) {
  console.error("CSS token & semantic hygiene check failed:\n" + errors.map((e) => `  - ${e}`).join("\n"));
  process.exit(1);
}

console.log("check:css-tokens passed (skin imports, inkade bridges, and *-text hygiene verified).");
