import fs from "node:fs";
import path from "node:path";
import postcss, { type Root } from "postcss";
import * as ts from "typescript";
import { normalizePosixPath, walkFiles } from "./lib/fs-walk.ts";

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

function parseCssRoot(
  css: string,
  from: string,
  errors?: string[],
): Root | null {
  try {
    return postcss.parse(css, { from });
  } catch (err) {
    if (errors) {
      errors.push(`${from}: failed to parse CSS (${err instanceof Error ? err.message : String(err)})`);
    }
    return null;
  }
}

function extractCssImportSpecifiers(css: string, from = "input.css"): string[] {
  const root = parseCssRoot(css, from);
  if (!root) return [];
  const specifiers: string[] = [];
  root.walkAtRules("import", (atRule) => {
    const match = /^\s*(?:url\(\s*(?:["']([^"']+)["']|([^"')]+?))\s*\)|["']([^"']+)["'])/i.exec(
      atRule.params,
    );
    const specifier = match?.[1] ?? match?.[2]?.trim() ?? match?.[3];
    if (specifier) {
      specifiers.push(specifier);
    }
  });
  return specifiers;
}

function unwrapTsExpression(node: ts.Expression): ts.Expression {
  let curr = node;
  while (ts.isParenthesizedExpression(curr) || ts.isAsExpression(curr) || ts.isSatisfiesExpression(curr)) {
    curr = curr.expression;
  }
  return curr;
}

function getStringLiteralValue(node: ts.Expression): string | null {
  const expr = unwrapTsExpression(node);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text;
  }
  return null;
}

interface ScannedTsFragment {
  readonly text: string;
  readonly line: number;
}

interface ScannedTsAsset {
  readonly fragments: readonly ScannedTsFragment[];
  readonly setPropertyDecls: ReadonlySet<string>;
  readonly inlineDecls: ReadonlySet<string>;
}

function scanTsAsset(fileName: string, rawContent: string): ScannedTsAsset {
  const scriptKind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(fileName, rawContent, ts.ScriptTarget.Latest, true, scriptKind);
  const fragments: ScannedTsFragment[] = [];
  const setPropertyDecls = new Set<string>();
  const inlineDecls = new Set<string>();

  const lineOf = (pos: number): number => sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
  const pushFragment = (text: string, pos: number): void => {
    fragments.push({ text, line: lineOf(pos) });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const firstArg = node.arguments[0];
      if (node.expression.name.text === "setProperty" && firstArg) {
        const keyLiteral = getStringLiteralValue(firstArg);
        if (keyLiteral && keyLiteral.startsWith("--")) {
          setPropertyDecls.add(keyLiteral);
        }
      }
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      pushFragment(node.text, node.getStart(sourceFile));
    } else if (ts.isTemplateExpression(node)) {
      pushFragment(node.head.text, node.head.getStart(sourceFile));
      for (const span of node.templateSpans) {
        pushFragment(span.literal.text, span.literal.getStart(sourceFile));
      }
    } else if (ts.isPropertyAssignment(node)) {
      let nameText: string | null = null;
      if (
        ts.isIdentifier(node.name) ||
        ts.isStringLiteral(node.name) ||
        ts.isNoSubstitutionTemplateLiteral(node.name)
      ) {
        nameText = node.name.text;
      } else if (ts.isComputedPropertyName(node.name)) {
        nameText = getStringLiteralValue(node.name.expression);
      }
      if (nameText && nameText.startsWith("--")) {
        inlineDecls.add(nameText);
      }
    } else if (ts.isJsxText(node)) {
      pushFragment(node.text, node.getStart(sourceFile));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return { fragments, setPropertyDecls, inlineDecls };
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

interface AssetScanIndex {
  readonly tsAssets: ReadonlyMap<string, ScannedTsAsset>;
  readonly cssRoots: ReadonlyMap<string, Root>;
  readonly setPropertyByDir: ReadonlyMap<string, ReadonlySet<string>>;
  readonly getFragments: (file: string) => readonly ScannedTsFragment[];
}

function collectCssFragments(root: Root): ScannedTsFragment[] {
  const fragments: ScannedTsFragment[] = [];
  root.walkDecls((decl) => {
    fragments.push({
      text: `${decl.prop}: ${decl.value}`,
      line: decl.source?.start?.line ?? 1,
    });
  });
  root.walkAtRules((atRule) => {
    const lowerName = atRule.name.toLowerCase();
    if (lowerName === "apply" || lowerName === "supports") {
      fragments.push({
        text: atRule.params,
        line: atRule.source?.start?.line ?? 1,
      });
    }
  });
  return fragments;
}

function scanAssetsForTokenAudit(repoRoot: string, errors: string[]): AssetScanIndex {
  const tsAssets = new Map<string, ScannedTsAsset>();
  const cssRoots = new Map<string, Root>();
  const cssFragments = new Map<string, readonly ScannedTsFragment[]>();
  const setPropertyByDir = new Map<string, Set<string>>();

  for (const root of TSX_SCAN_ROOTS) {
    for (const file of listAssetFiles(repoRoot, root, true)) {
      if (tsAssets.has(file) || cssRoots.has(file)) continue;
      const rawContent = fs.readFileSync(path.join(repoRoot, file), "utf8");
      if (file.endsWith(".css")) {
        const parsed = parseCssRoot(rawContent, file, errors);
        if (parsed) {
          cssRoots.set(file, parsed);
          cssFragments.set(file, collectCssFragments(parsed));
        }
        continue;
      }
      const scanned = scanTsAsset(file, rawContent);
      tsAssets.set(file, scanned);
      if (scanned.setPropertyDecls.size > 0) {
        const dirKey = path.posix.dirname(normalizePosixPath(file));
        let dirSet = setPropertyByDir.get(dirKey);
        if (!dirSet) {
          dirSet = new Set<string>();
          setPropertyByDir.set(dirKey, dirSet);
        }
        for (const prop of scanned.setPropertyDecls) dirSet.add(prop);
      }
    }
  }

  return {
    tsAssets,
    cssRoots,
    setPropertyByDir,
    getFragments: (file: string): readonly ScannedTsFragment[] => {
      const tsAsset = tsAssets.get(file);
      if (tsAsset) return tsAsset.fragments;
      return cssFragments.get(file) ?? [];
    },
  };
}

function collectDeclaredCustomProps(root: Root, out: Set<string>): void {
  root.walkDecls((decl) => {
    if (decl.prop.startsWith("--")) {
      out.add(decl.prop);
    }
  });
}

function collectDeclaredAuthorityTokens(repoRoot: string): Set<string> {
  const tokenAuthorityFiles = [
    ...listAssetFiles(repoRoot, "packages/ui/src/theme").filter((f) => f.endsWith(".css")),
    ...listAssetFiles(repoRoot, "packages/ui/src/control-ui").filter((f) => f.endsWith(".css")),
    "apps/web/src/index.css",
  ];
  const declaredTokens = new Set<string>();
  for (const rel of tokenAuthorityFiles) {
    const full = path.join(repoRoot, rel);
    if (!fs.existsSync(full)) continue;
    const root = parseCssRoot(fs.readFileSync(full, "utf8"), rel);
    if (root) collectDeclaredCustomProps(root, declaredTokens);
  }
  const cuThemeCandidates = [
    path.join(repoRoot, "packages/ui/node_modules/@ctrl-ui/react/dist/styles/theme.css"),
    path.join(repoRoot, "node_modules/@ctrl-ui/react/dist/styles/theme.css"),
  ];
  for (const candidate of cuThemeCandidates) {
    if (!fs.existsSync(candidate)) continue;
    const root = parseCssRoot(fs.readFileSync(candidate, "utf8"), candidate);
    if (root) collectDeclaredCustomProps(root, declaredTokens);
  }
  return declaredTokens;
}

function auditUndeclaredTokenRefs(
  repoRoot: string,
  assets: AssetScanIndex,
  declaredTokens: ReadonlySet<string>,
  errors: string[],
): void {
  // Scoped setProperty tracking: only declarations in the same file or same directory may satisfy a ref.
  const GUARDED_TOKEN_REF_RE =
    /var\(\s*(--(?:radius|shadow|z|duration|ease|inkade)-[a-z0-9-]+)\s*(?:,|\))/g;
  for (const root of TSX_SCAN_ROOTS) {
    for (const file of listAssetFiles(repoRoot, root, true)) {
      const dirKey = path.posix.dirname(normalizePosixPath(file));
      const localDecls = new Set<string>(assets.setPropertyByDir.get(dirKey) ?? []);
      const tsAsset = assets.tsAssets.get(file);
      if (tsAsset) {
        for (const decl of tsAsset.inlineDecls) localDecls.add(decl);
      } else {
        const cssRoot = assets.cssRoots.get(file);
        if (cssRoot) collectDeclaredCustomProps(cssRoot, localDecls);
      }
      for (const fragment of assets.getFragments(file)) {
        for (const m of fragment.text.matchAll(GUARDED_TOKEN_REF_RE)) {
          const token = m[1];
          if (token && !declaredTokens.has(token) && !localDecls.has(token)) {
            errors.push(
              `${file}:${fragment.line} references undeclared CSS token "${token}"; declare it in packages/ui/src/theme/tokens.css or use an existing semantic token (e.g. --radius-control, --radius-card, --radius-panel)`,
            );
          }
        }
      }
    }
  }
}

export function auditCssTokens(repoRoot: string): CssTokenAuditResult {
  const errors: string[] = [];

  // 1. Verify default inkade skin in control-ui.css, lazy skin-loader.ts coverage, and static all-skins.css parity
  const controlUiRel = "packages/ui/src/control-ui/control-ui.css";
  const controlUiCss = readOptionalFile(path.join(repoRoot, controlUiRel));
  const controlUiRoot =
    controlUiCss !== null ? parseCssRoot(controlUiCss, controlUiRel, errors) : null;
  auditSkinCoverage(repoRoot, controlUiCss, errors);

  // 2. Verify inkade semantic bridges exist in the single canonical control-ui.css (comments ignored via PostCSS AST)
  if (controlUiRoot === null) {
    if (controlUiCss === null) {
      errors.push(`Missing required Control UI stylesheet: ${controlUiRel}`);
    }
  } else {
    const controlUiProps = new Set<string>();
    collectDeclaredCustomProps(controlUiRoot, controlUiProps);
    for (const token of REQUIRED_INKADE_TOKENS) {
      if (!controlUiProps.has(token)) {
        errors.push(`${controlUiRel} is missing required bridge token declaration: ${token}`);
      }
    }
  }

  // Pre-scan assets once: PostCSS AST for CSS, TS AST literal/property/call extraction for TS/TSX
  const assets = scanAssetsForTokenAudit(repoRoot, errors);

  // 3. Forbid semantic *-foreground misuse on non-solid text/icons in app/editor/ui sources
  const FORBIDDEN_RE = /\b(text-|hover:text-|var\(--)(destructive|info|success|warning)-foreground\b/;
  for (const root of TSX_SCAN_ROOTS) {
    for (const file of listAssetFiles(repoRoot, root, true)) {
      for (const fragment of assets.getFragments(file)) {
        if (FORBIDDEN_RE.test(fragment.text)) {
          errors.push(`${file}:${fragment.line} uses *-foreground for text/icon; use *-text instead`);
        }
      }
    }
  }

  // 4. Verify L1 framework layout/geometry/z-index tokens are declared in tokens.css (comments ignored via PostCSS AST)
  const tokensRel = "packages/ui/src/theme/tokens.css";
  const tokensCss = readOptionalFile(path.join(repoRoot, tokensRel));
  if (tokensCss === null) {
    errors.push(`Missing ${tokensRel}`);
  } else {
    const tokensRoot = parseCssRoot(tokensCss, tokensRel, errors);
    if (tokensRoot) {
      const tokenProps = new Set<string>();
      collectDeclaredCustomProps(tokensRoot, tokenProps);
      for (const token of REQUIRED_L1_LAYOUT_TOKENS) {
        if (!tokenProps.has(token)) {
          errors.push(`${tokensRel} is missing required L1 layout token: ${token}`);
        }
      }
    }
  }

  // 5. Forbid skin stylesheets from declaring/overriding --inkade-* or --z-* L1 tokens (comments ignored via PostCSS AST)
  const SKIN_L1_PROP_RE = /^(?:--inkade-[a-z0-9-]+|--z-[a-z0-9-]+)$/i;
  for (const skinFile of listAssetFiles(repoRoot, "packages/ui/src/vendor/skins")) {
    if (!skinFile.endsWith(".css")) continue;
    const skinRoot = parseCssRoot(fs.readFileSync(path.join(repoRoot, skinFile), "utf8"), skinFile, errors);
    skinRoot?.walkDecls((decl) => {
      if (SKIN_L1_PROP_RE.test(decl.prop)) {
        errors.push(
          `${skinFile}:${decl.source?.start?.line ?? 1} declares L1 token "${decl.prop}"; skins must not override L1 --inkade-* / --z-* tokens (declare exclusively in packages/ui/src/theme/tokens.css)`,
        );
      }
    });
  }

  // 6. Forbid control-ui.css from shadowing L1 --inkade-* layout or --z-* tokens declared in tokens.css
  controlUiRoot?.walkDecls((decl) => {
    if (!SKIN_L1_PROP_RE.test(decl.prop)) return;
    const isAllowedBridge = ALLOWED_CONTROL_UI_BRIDGE_PREFIXES.some((prefix) =>
      decl.prop.startsWith(prefix),
    );
    if (!isAllowedBridge) {
      errors.push(
        `${controlUiRel}:${decl.source?.start?.line ?? 1} shadows L1 token "${decl.prop}"; keep L1 --inkade-* geometry and --z-* exclusively in packages/ui/src/theme/tokens.css`,
      );
    }
  });

  // 7. Verify all referenced --radius-*, --shadow-*, --z-*, --duration-*, --ease-*, --inkade-* tokens are declared
  auditUndeclaredTokenRefs(repoRoot, assets, collectDeclaredAuthorityTokens(repoRoot), errors);

  // 8. Forbid thick/colored left-border card stripes (e.g. border-l-4, border-l-amber-400, border-l-primary/40)
  const FORBIDDEN_LEFT_STRIPE_RE =
    /\b(?:border-l-[348]|border-l-(?:amber|emerald|sky|blue|rose|red|green|yellow|orange|purple|violet|teal|cyan|pink|primary|warning|success|destructive|info)(?:-[0-9]+|\/[0-9]+)?)\b|border-left:\s*[3-9]px\s+solid\s+var\(--accent/;
  for (const root of ["apps/web/src", "packages/editor/src", "packages/editor-host/src"] as const) {
    for (const file of listAssetFiles(repoRoot, root, true)) {
      for (const fragment of assets.getFragments(file)) {
        const m = fragment.text.match(FORBIDDEN_LEFT_STRIPE_RE);
        if (m) {
          errors.push(
            `${file}:${fragment.line} uses forbidden left-border stripe "${m[0]}"; use uniform 1px border + subtle color dot/badge instead`,
          );
        }
      }
    }
  }

  // 9. The calendar surface must never reintroduce decorative left-edge stripes: every event is a
  //    uniform-rim pill, and a left stripe breaks that silhouette next to the completion checkbox.
  const calendarRel = "packages/ui/src/theme/fullcalendar.css";
  const calendarThemeCss = readOptionalFile(path.join(repoRoot, calendarRel));
  if (calendarThemeCss !== null) {
    const calendarRoot = parseCssRoot(calendarThemeCss, calendarRel, errors);
    calendarRoot?.walkDecls((decl) => {
      if (decl.prop.toLowerCase() === "border-left") {
        errors.push(
          `${calendarRel}:${decl.source?.start?.line ?? 1} declares a left-edge stripe; calendar pills use one uniform 1px rim (and a color dot) instead`,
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

function ruleHasDecl(rule: import("postcss").Rule, propName: string): boolean {
  const expected = propName.toLowerCase();
  return rule.nodes.some(
    (node) => node.type === "decl" && node.prop.toLowerCase() === expected,
  );
}

function auditSkinCardBadgeAndTiming(repoRoot: string, errors: string[]): void {
  const skinFiles = [
    ...listAssetFiles(repoRoot, "packages/ui/src/control-ui", true),
    ...listAssetFiles(repoRoot, "packages/ui/src/vendor/skins", true),
  ].filter((file) => file.endsWith(".css"));

  const skinRulesByGroup = new Map<string, import("postcss").Rule[]>();
  for (const file of skinFiles) {
    const cssRoot = parseCssRoot(fs.readFileSync(path.join(repoRoot, file), "utf8"), file, errors);
    if (!cssRoot) continue;
    const groupKey = file.startsWith("packages/ui/src/vendor/skins/")
      ? (file.split("/")[4] ?? file)
      : file;
    let groupRules = skinRulesByGroup.get(groupKey);
    if (!groupRules) {
      groupRules = [];
      skinRulesByGroup.set(groupKey, groupRules);
    }

    cssRoot.walkDecls((decl) => {
      if (
        decl.prop.toLowerCase() === "--cui-card-border-width" &&
        /^0(?:px|rem|em)?$/i.test(decl.value.trim())
      ) {
        errors.push(
          `${file}:${decl.source?.start?.line ?? 1} sets --cui-card-border-width to 0; preserve visible card rim (>= 1px) so cards stay bounded with shadow-none`,
        );
      }
    });

    cssRoot.walkRules((rule) => {
      groupRules.push(rule);
      const selector = rule.selector;
      if (
        selector.includes('[data-control-family="badge"]') &&
        selector.includes('[data-variant="default"]') &&
        !selector.includes("[data-color=") &&
        !selector.includes('[data-control-family="app-shell-corner"]') &&
        ruleHasDecl(rule, "--cui-badge-background")
      ) {
        errors.push(
          `${file}:${rule.source?.start?.line ?? 1} overrides --cui-badge-background on [data-variant="default"] without [data-color=...], breaking primary/semantic badge contrast`,
        );
      }
    });
  }

  for (const [skinKey, rules] of skinRulesByGroup) {
    const overridesNeutralBg = rules.some(
      (rule) =>
        rule.selector.includes('[data-color="neutral"][data-variant="default"]') &&
        ruleHasDecl(rule, "--cui-badge-background"),
    );
    if (overridesNeutralBg) {
      const hasPrimaryRule = rules.some(
        (rule) =>
          rule.selector.includes('[data-control-family="badge"]') &&
          rule.selector.includes('[data-color="primary"][data-variant="default"]') &&
          ruleHasDecl(rule, "--cui-badge-foreground"),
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
    const skinRoot = parseCssRoot(skinCss, relPath, errors);
    if (!skinRoot) continue;
    const selectors: string[] = [];
    skinRoot.walkRules((rule) => {
      selectors.push(rule.selector);
    });
    for (const color of REQUIRED_BODY_BADGE_COLORS) {
      const expected = `[data-skin="${skinName}"] :where([data-control-family="badge"][data-slot="root"][data-color="${color}"][data-variant="default"])`;
      if (!selectors.some((sel) => sel.includes(expected))) {
        errors.push(
          `${relPath} must lift [data-color="${color}"][data-variant="default"] badge styling to [data-skin="${skinName}"] root scope`,
        );
      }
    }
  }

  const tokensBaseRel = "packages/ui/src/theme/tokens-base.css";
  const tokensBaseCss = readOptionalFile(path.join(repoRoot, tokensBaseRel)) ?? "";
  const tokensBaseRoot = parseCssRoot(tokensBaseCss, tokensBaseRel, errors);
  let fastRaw = "";
  let fastMs = Number.NaN;
  tokensBaseRoot?.walkDecls((decl) => {
    if (decl.prop.toLowerCase() !== "--duration-fast") return;
    fastRaw = decl.value.trim();
    const fastMatch = /^([\d.]+)(ms|s)$/i.exec(fastRaw);
    if (fastMatch?.[1]) {
      fastMs = fastMatch[2]?.toLowerCase() === "s" ? Number(fastMatch[1]) * 1000 : Number(fastMatch[1]);
    }
  });
  if (!Number.isFinite(fastMs) || fastMs > 160) {
    errors.push(
      `${tokensBaseRel} must keep --duration-fast <= 160ms (found ${fastRaw || "missing"})`,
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
    "check:css-tokens passed (PostCSS AST parsing, skin-loader.ts & all-skins.css coverage, directory-scoped AST setProperty tracking, L1 --inkade-* lock, skin namespace isolation, inkade bridges, declared token refs, left-stripe ban, and *-text hygiene verified).",
  );
}

if (import.meta.main) {
  main();
}
