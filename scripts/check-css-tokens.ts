import fs from "node:fs";
import path from "node:path";
import * as ts from "typescript";
import { walkFiles } from "./lib/fs-walk.ts";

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
  "--inkade-pane-header-h",
  "--inkade-pane-divider",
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
  "packages/editor-host/src",
  "packages/ui/src/primitives",
  "packages/ui/src/composites",
  "packages/ui/src/appearance",
  "packages/ui/src/control-ui",
] as const;

function listAssetFiles(repoRoot: string, dir: string, excludeTests = false): string[] {
  return walkFiles(dir, {
    rootDir: repoRoot,
    extensions: [".ts", ".tsx", ".css"],
    excludeTestFiles: excludeTests,
    relativePaths: true,
  });
}

function parseSkinIdsFromSource(skinTsx: string): string[] | null {
  const sourceFile = ts.createSourceFile("skin.tsx", skinTsx, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found: string[] | null = null;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "INKADE_SKIN_IDS" && node.initializer) {
      let expr: ts.Expression = node.initializer;
      while (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isParenthesizedExpression(expr)) {
        expr = expr.expression;
      }
      if (ts.isArrayLiteralExpression(expr)) {
        found = expr.elements
          .filter((el): el is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
            ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el),
          )
          .map((el) => el.text);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractCssImportSpecifiers(css: string): string[] {
  const stripped = stripCssComments(css);
  const specifiers: string[] = [];
  const importRe = /@import\s+(?:url\(\s*)?["']([^"']+)["']\s*\)?[^;]*;/g;
  for (const match of stripped.matchAll(importRe)) {
    const specifier = match[1];
    if (specifier) {
      specifiers.push(specifier);
    }
  }
  return specifiers;
}

function getStringLiteralValue(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function findFirstDynamicImportSpecifier(node: ts.Node): string | null {
  let specifier: string | null = null;
  const visit = (child: ts.Node): void => {
    if (specifier !== null) return;
    if (
      ts.isCallExpression(child) &&
      child.expression.kind === ts.SyntaxKind.ImportKeyword &&
      child.arguments.length >= 1
    ) {
      const firstArg = child.arguments[0];
      if (firstArg) {
        const literal = getStringLiteralValue(firstArg);
        if (literal !== null) {
          specifier = literal;
          return;
        }
      }
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return specifier;
}

function parseSkinLoaderDynamicImports(skinLoaderSource: string): Map<string, string> {
  const sourceFile = ts.createSourceFile(
    "skin-loader.ts",
    skinLoaderSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const imports = new Map<string, string>();

  const visit = (node: ts.Node): void => {
    if (ts.isCaseClause(node)) {
      const skinId = getStringLiteralValue(node.expression);
      if (skinId !== null) {
        for (const stmt of node.statements) {
          const spec = findFirstDynamicImportSpecifier(stmt);
          if (spec !== null) {
            imports.set(skinId, spec);
            break;
          }
        }
      }
    } else if (ts.isPropertyAssignment(node)) {
      let key: string | null = null;
      if (
        ts.isIdentifier(node.name) ||
        ts.isStringLiteral(node.name) ||
        ts.isNoSubstitutionTemplateLiteral(node.name)
      ) {
        key = node.name.text;
      }
      if (key !== null) {
        const spec = findFirstDynamicImportSpecifier(node.initializer);
        if (spec !== null) {
          imports.set(key, spec);
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return imports;
}

function extractStaticImportSpecifiers(source: string, fileName: string): string[] {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const specifiers: string[] = [];
  for (const stmt of sourceFile.statements) {
    if (ts.isImportDeclaration(stmt)) {
      const literal = getStringLiteralValue(stmt.moduleSpecifier);
      if (literal !== null) {
        specifiers.push(literal);
      }
    }
  }
  return specifiers;
}

function auditSkinCoverage(
  repoRoot: string,
  controlUiCss: string | null,
  errors: string[],
): void {
  const controlUiDir = path.join(repoRoot, "packages/ui/src/control-ui");
  const skinSource =
    readOptionalFile(path.join(controlUiDir, "skin-ids.ts")) ??
    readOptionalFile(path.join(controlUiDir, "skin.tsx"));
  const skinLoaderSource = readOptionalFile(path.join(controlUiDir, "skin-loader.ts"));
  const allSkinsCss = readOptionalFile(path.join(controlUiDir, "all-skins.css"));

  if (skinSource === null) {
    errors.push("Missing packages/ui/src/control-ui/skin-ids.ts (or skin.tsx)");
  }
  if (controlUiCss === null) {
    errors.push("Missing packages/ui/src/control-ui/control-ui.css");
  }
  if (skinLoaderSource === null) {
    errors.push("Missing packages/ui/src/control-ui/skin-loader.ts");
  }
  if (allSkinsCss === null) {
    errors.push("Missing packages/ui/src/control-ui/all-skins.css");
  }
  if (
    skinSource === null ||
    controlUiCss === null ||
    skinLoaderSource === null ||
    allSkinsCss === null
  ) {
    return;
  }

  const skinIds = parseSkinIdsFromSource(skinSource);
  if (!skinIds || skinIds.length === 0) {
    errors.push("Could not parse INKADE_SKIN_IDS in packages/ui/src/control-ui/skin-ids.ts");
    return;
  }

  const controlUiImports = extractCssImportSpecifiers(controlUiCss);
  if (skinIds.includes("inkade")) {
    const expectedInkadeSkinPath = path.resolve(controlUiDir, "inkade-skin.css");
    const importsInkadeSkin = controlUiImports.some(
      (spec) => path.resolve(controlUiDir, spec) === expectedInkadeSkinPath,
    );
    if (!importsInkadeSkin) {
      errors.push(
        'Default skin "inkade" is missing @import "./inkade-skin.css" in packages/ui/src/control-ui/control-ui.css',
      );
    } else if (!fs.existsSync(expectedInkadeSkinPath)) {
      errors.push("Missing default skin stylesheet packages/ui/src/control-ui/inkade-skin.css");
    }
  }

  for (const spec of controlUiImports) {
    if (/(?:^|\/)vendor\/skins\/([^/]+)\//.test(spec)) {
      errors.push(
        `packages/ui/src/control-ui/control-ui.css must not statically @import non-default skin "${spec}"; load it via skin-loader.ts and all-skins.css instead`,
      );
    }
  }

  const loaderImports = parseSkinLoaderDynamicImports(skinLoaderSource);
  const allSkinsImports = extractCssImportSpecifiers(allSkinsCss);
  const allSkinsResolved = new Set(allSkinsImports.map((spec) => path.resolve(controlUiDir, spec)));
  const nonDefaultSkinIds = skinIds.filter((id) => id !== "inkade");
  const nonDefaultSkinSet = new Set(nonDefaultSkinIds);

  for (const id of nonDefaultSkinIds) {
    const expectedSkinCssPath = path.resolve(
      repoRoot,
      "packages/ui/src/vendor/skins",
      id,
      "skin.css",
    );
    if (!fs.existsSync(expectedSkinCssPath)) {
      errors.push(`Skin "${id}" stylesheet packages/ui/src/vendor/skins/${id}/skin.css does not exist`);
    }

    const loaderSpec = loaderImports.get(id);
    if (!loaderSpec) {
      errors.push(
        `Skin "${id}" is registered in INKADE_SKIN_IDS but missing dynamic import() mapping in packages/ui/src/control-ui/skin-loader.ts`,
      );
    } else {
      const targetPath = path.resolve(controlUiDir, loaderSpec);
      if (!fs.existsSync(targetPath)) {
        errors.push(
          `Skin "${id}" dynamic import "${loaderSpec}" in packages/ui/src/control-ui/skin-loader.ts points to missing file`,
        );
      } else if (targetPath.endsWith(".css")) {
        if (targetPath !== expectedSkinCssPath) {
          errors.push(
            `Skin "${id}" dynamic import "${loaderSpec}" in packages/ui/src/control-ui/skin-loader.ts does not resolve to vendor/skins/${id}/skin.css`,
          );
        }
      } else {
        const wrapperSource = fs.readFileSync(targetPath, "utf8");
        const wrapperImports = extractStaticImportSpecifiers(wrapperSource, path.basename(targetPath));
        const wrapperDir = path.dirname(targetPath);
        const importsExpectedSkin = wrapperImports.some(
          (spec) => path.resolve(wrapperDir, spec) === expectedSkinCssPath,
        );
        if (!importsExpectedSkin) {
          errors.push(
            `Skin "${id}" loader module "${loaderSpec}" does not import vendor/skins/${id}/skin.css`,
          );
        }
      }
    }

    if (!allSkinsResolved.has(expectedSkinCssPath)) {
      errors.push(
        `Skin "${id}" is registered in INKADE_SKIN_IDS but missing @import "../vendor/skins/${id}/skin.css" in packages/ui/src/control-ui/all-skins.css`,
      );
    }
  }

  for (const mappedId of loaderImports.keys()) {
    if (!nonDefaultSkinSet.has(mappedId)) {
      errors.push(
        `packages/ui/src/control-ui/skin-loader.ts maps unregistered or default skin "${mappedId}"`,
      );
    }
  }

  for (const spec of allSkinsImports) {
    const match = spec.match(/(?:^|\/)vendor\/skins\/([^/]+)\//);
    const skinId = match?.[1];
    if (skinId && !nonDefaultSkinSet.has(skinId)) {
      errors.push(
        `packages/ui/src/control-ui/all-skins.css imports unregistered or default skin "${skinId}"`,
      );
    }
  }
}

function readOptionalFile(fullPath: string): string | null {
  return fs.existsSync(fullPath) ? fs.readFileSync(fullPath, "utf8") : null;
}

export interface CssTokenAuditResult {
  readonly errors: readonly string[];
}

export function auditCssTokens(repoRoot: string): CssTokenAuditResult {
  const errors: string[] = [];

  // 1. Verify default inkade skin in control-ui.css, lazy skin-loader.ts coverage, and static all-skins.css parity
  const controlUiCssPath = path.join(repoRoot, "packages/ui/src/control-ui/control-ui.css");
  const controlUiCss = readOptionalFile(controlUiCssPath);
  auditSkinCoverage(repoRoot, controlUiCss, errors);

  // 2. Verify inkade semantic bridges exist in the single canonical control-ui.css
  for (const cssPath of [
    "packages/ui/src/control-ui/control-ui.css",
  ]) {
    const css = readOptionalFile(path.join(repoRoot, cssPath));
    if (css === null) {
      errors.push(`Missing required Control UI stylesheet: ${cssPath}`);
      continue;
    }
    for (const token of REQUIRED_INKADE_TOKENS) {
      if (!css.includes(`${token}:`)) {
        errors.push(`${cssPath} is missing required bridge token declaration: ${token}`);
      }
    }
  }

  // 3. Forbid semantic *-foreground misuse on non-solid text/icons in app/editor/ui sources
  const FORBIDDEN_RE = /\b(text-|hover:text-|var\(--)(destructive|info|success|warning)-foreground\b/;
  for (const root of TSX_SCAN_ROOTS) {
    for (const file of listAssetFiles(repoRoot, root, true)) {
      const lines = fs.readFileSync(path.join(repoRoot, file), "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (FORBIDDEN_RE.test(line)) {
          errors.push(`${file}:${idx + 1} uses *-foreground for text/icon; use *-text instead`);
        }
      });
    }
  }

  // 4. Verify L1 framework layout/geometry/z-index tokens are declared in tokens.css
  const tokensCss = readOptionalFile(path.join(repoRoot, "packages/ui/src/theme/tokens.css"));
  if (tokensCss === null) {
    errors.push("Missing packages/ui/src/theme/tokens.css");
  } else {
    for (const token of REQUIRED_L1_LAYOUT_TOKENS) {
      if (!tokensCss.includes(`${token}:`)) {
        errors.push(
          `packages/ui/src/theme/tokens.css is missing required L1 layout token: ${token}`,
        );
      }
    }
  }

  // 5. Forbid skin stylesheets from declaring/overriding --inkade-* or --z-* L1 tokens
  const SKIN_L1_DECL_RE = /(--inkade-[a-z0-9-]+|--z-[a-z0-9-]+)\s*:/i;
  for (const skinFile of listAssetFiles(repoRoot, "packages/ui/src/vendor/skins")) {
    if (!skinFile.endsWith(".css")) continue;
    const lines = fs.readFileSync(path.join(repoRoot, skinFile), "utf8").split("\n");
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
  if (controlUiCss !== null) {
    const controlUiLines = controlUiCss.split("\n");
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
  }

  // 7. Verify all referenced --radius-*, --shadow-*, --z-*, --duration-*, --ease-*, --inkade-* tokens are declared
  const TOKEN_AUTHORITY_FILES = [
    ...listAssetFiles(repoRoot, "packages/ui/src/theme").filter((f) => f.endsWith(".css")),
    ...listAssetFiles(repoRoot, "packages/ui/src/control-ui").filter((f) => f.endsWith(".css")),
    "apps/web/src/index.css",
  ];
  const declaredTokens = new Set<string>();
  const DECL_RE = /(--[a-z0-9-]+)\s*:/gi;
  for (const rel of TOKEN_AUTHORITY_FILES) {
    const full = path.join(repoRoot, rel);
    if (!fs.existsSync(full)) continue;
    const content = fs.readFileSync(full, "utf8");
    for (const m of content.matchAll(DECL_RE)) {
      declaredTokens.add(m[1]!);
    }
  }
  const cuThemeCandidates = [
    path.join(repoRoot, "packages/ui/node_modules/@ctrl-ui/react/dist/styles/theme.css"),
    path.join(repoRoot, "node_modules/@ctrl-ui/react/dist/styles/theme.css"),
  ];
  for (const candidate of cuThemeCandidates) {
    if (!fs.existsSync(candidate)) continue;
    const content = fs.readFileSync(candidate, "utf8");
    for (const m of content.matchAll(DECL_RE)) {
      declaredTokens.add(m[1]!);
    }
  }

  const GUARDED_TOKEN_REF_RE =
    /var\(\s*(--(?:radius|shadow|z|duration|ease|inkade)-[a-z0-9-]+)\s*(?:,|\))/g;
  const SET_PROPERTY_DECL_RE = /setProperty\(\s*["'](--[a-z0-9-]+)["']/gi;
  for (const root of TSX_SCAN_ROOTS) {
    const rootFiles = listAssetFiles(repoRoot, root, true);
    const rootSetPropertyDecls = new Set<string>();
    const fileContents = new Map<string, string>();
    for (const file of rootFiles) {
      const rawContent = fs.readFileSync(path.join(repoRoot, file), "utf8");
      fileContents.set(file, rawContent);
      for (const m of rawContent.matchAll(SET_PROPERTY_DECL_RE)) {
        if (m[1]) rootSetPropertyDecls.add(m[1]);
      }
    }
    for (const [file, rawContent] of fileContents) {
      const fileLocalDecls = new Set<string>(rootSetPropertyDecls);
      for (const m of rawContent.matchAll(DECL_RE)) {
        fileLocalDecls.add(m[1]!);
      }
      const lines = rawContent.split("\n");
      lines.forEach((line, idx) => {
        for (const m of line.matchAll(GUARDED_TOKEN_REF_RE)) {
          const token = m[1]!;
          if (!declaredTokens.has(token) && !fileLocalDecls.has(token)) {
            errors.push(
              `${file}:${idx + 1} references undeclared CSS token "${token}"; declare it in packages/ui/src/theme/tokens.css or use an existing semantic token (e.g. --radius-control, --radius-card, --radius-panel)`,
            );
          }
        }
      });
    }
  }

  // 8. Forbid thick/colored left-border card stripes (e.g. border-l-4, border-l-amber-400, border-l-primary/40)
  const FORBIDDEN_LEFT_STRIPE_RE =
    /\b(?:border-l-[348]|border-l-(?:amber|emerald|sky|blue|rose|red|green|yellow|orange|purple|violet|teal|cyan|pink|primary|warning|success|destructive|info)(?:-[0-9]+|\/[0-9]+)?)\b|border-left:\s*[3-9]px\s+solid\s+var\(--accent/;
  for (const root of ["apps/web/src", "packages/editor/src", "packages/editor-host/src"] as const) {
    for (const file of listAssetFiles(repoRoot, root, true)) {
      const lines = fs.readFileSync(path.join(repoRoot, file), "utf8").split("\n");
      lines.forEach((line, idx) => {
        const m = line.match(FORBIDDEN_LEFT_STRIPE_RE);
        if (m) {
          errors.push(
            `${file}:${idx + 1} uses forbidden left-border stripe "${m[0]}"; use uniform 1px border + subtle color dot/badge instead`,
          );
        }
      });
    }
  }

  // 9. The calendar surface must never reintroduce decorative left-edge stripes: every event is a
  //    uniform-rim pill, and a left stripe breaks that silhouette next to the completion checkbox.
  const calendarThemeCss = readOptionalFile(
    path.join(repoRoot, "packages/ui/src/theme/fullcalendar.css"),
  );
  if (calendarThemeCss !== null) {
    maskCssCommentsPreserveLines(calendarThemeCss).split("\n").forEach((line, idx) => {
      if (/(?<![-\w])border-left\s*:/i.test(line)) {
        errors.push(
          `packages/ui/src/theme/fullcalendar.css:${idx + 1} declares a left-edge stripe; calendar pills use one uniform 1px rim (and a color dot) instead`,
        );
      }
    });
  }

  auditSkinCardBadgeAndTiming(repoRoot, errors);

  return { errors };
}

const REQUIRED_BODY_BADGE_COLORS = [
  "neutral",
  "primary",
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
] as const;

function maskCssCommentsPreserveLines(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
}

function auditSkinCardBadgeAndTiming(repoRoot: string, errors: string[]): void {
  const skinFiles = [
    ...listAssetFiles(repoRoot, "packages/ui/src/control-ui", true),
    ...listAssetFiles(repoRoot, "packages/ui/src/vendor/skins", true),
  ].filter((file) => file.endsWith(".css"));

  const skinCssByGroup = new Map<string, string>();
  for (const file of skinFiles) {
    const masked = maskCssCommentsPreserveLines(fs.readFileSync(path.join(repoRoot, file), "utf8"));
    const groupKey = file.startsWith("packages/ui/src/vendor/skins/")
      ? (file.split("/")[4] ?? file)
      : file;
    skinCssByGroup.set(groupKey, `${skinCssByGroup.get(groupKey) ?? ""}\n${masked}`);

    masked.split("\n").forEach((line, idx) => {
      if (/--cui-card-border-width\s*:\s*0(?:px|rem|em)?\s*;/i.test(line)) {
        errors.push(
          `${file}:${idx + 1} sets --cui-card-border-width to 0; preserve visible card rim (>= 1px) so cards stay bounded with shadow-none`,
        );
      }
    });

    for (const ruleMatch of masked.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = ruleMatch[1] ?? "";
      const body = ruleMatch[2] ?? "";
      if (
        selector.includes('[data-control-family="badge"]') &&
        selector.includes('[data-variant="default"]') &&
        !selector.includes("[data-color=") &&
        !selector.includes('[data-control-family="app-shell-corner"]') &&
        /--cui-badge-background\s*:/.test(body)
      ) {
        const lineNo = masked.slice(0, ruleMatch.index ?? 0).split("\n").length;
        errors.push(
          `${file}:${lineNo} overrides --cui-badge-background on [data-variant="default"] without [data-color=...], breaking primary/semantic badge contrast`,
        );
      }
    }
  }

  for (const [skinKey, combinedCss] of skinCssByGroup) {
    const overridesNeutralBg = /\[data-color="neutral"\]\[data-variant="default"\]\s*\)?\s*\{[^}]*--cui-badge-background\s*:/s.test(
      combinedCss,
    );
    if (overridesNeutralBg) {
      const hasPrimaryRule =
        /\[data-control-family="badge"\][^{}]*\[data-color="primary"\]\[data-variant="default"\][^{}]*\{[^}]*--cui-badge-foreground\s*:/s.test(
          combinedCss,
        );
      if (!hasPrimaryRule) {
        errors.push(
          `skin "${skinKey}" customizes [data-color="neutral"][data-variant="default"] badge background without pairing [data-color="primary"][data-variant="default"] foreground/background rules`,
        );
      }
    }
  }

  for (const [skinName, relPath] of [
    ["windows-98", "packages/ui/src/vendor/skins/windows-98/skin.css"],
    ["xp", "packages/ui/src/vendor/skins/xp/skin.css"],
  ] as const) {
    const skinCss = readOptionalFile(path.join(repoRoot, relPath));
    if (!skinCss) continue;
    for (const color of REQUIRED_BODY_BADGE_COLORS) {
      const expected = `[data-skin="${skinName}"] :where([data-control-family="badge"][data-slot="root"][data-color="${color}"][data-variant="default"])`;
      if (!skinCss.includes(expected)) {
        errors.push(
          `${relPath} must lift [data-color="${color}"][data-variant="default"] badge styling to [data-skin="${skinName}"] root scope`,
        );
      }
    }
  }

  const tokensBaseRel = "packages/ui/src/theme/tokens-base.css";
  const tokensBaseCss = readOptionalFile(path.join(repoRoot, tokensBaseRel)) ?? "";
  const fastMatch = /--duration-fast\s*:\s*([\d.]+)(ms|s)\s*;/i.exec(stripCssComments(tokensBaseCss));
  let fastMs = Number.NaN;
  if (fastMatch?.[1]) {
    fastMs = fastMatch[2]?.toLowerCase() === "s" ? Number(fastMatch[1]) * 1000 : Number(fastMatch[1]);
  }
  if (!Number.isFinite(fastMs) || fastMs > 160) {
    errors.push(
      `${tokensBaseRel} must keep --duration-fast <= 160ms (found ${fastMatch?.[1] ?? "missing"}${fastMatch?.[2] ?? ""})`,
    );
  }
}

function main(): void {
  const { errors } = auditCssTokens(ROOT);
  if (errors.length > 0) {
    console.error("CSS token & semantic hygiene check failed:\n" + errors.map((e) => `  - ${e}`).join("\n"));
    process.exit(1);
  }

  console.log(
    "check:css-tokens passed (skin-loader.ts & all-skins.css coverage, L1 --inkade-* lock, skin namespace isolation, inkade bridges, declared token refs, left-stripe ban, and *-text hygiene verified).",
  );
}

if (import.meta.main) {
  main();
}
