import fs from "node:fs";
import path from "node:path";
import type { Node, Root } from "postcss";
import * as ts from "typescript";
import { normalizePosixPath } from "./fs-walk.ts";

export interface ScannedTsFragment {
  readonly text: string;
  readonly line: number;
}

const REQUIRED_SEMANTIC_BOUNDARY_TOKENS = [
  "--info-border",
  "--info-subtle",
  "--success-border",
  "--success-subtle",
  "--warning-border",
  "--warning-subtle",
  "--destructive-border",
  "--destructive-subtle",
] as const;

const REQUIRED_CUSTOM_PILL_RADIUS_SKINS = [
  "cuicui",
  "linear",
  "mastra",
  "sketch",
  "xp",
  "windows-98",
  "rig",
] as const;

const CANONICAL_PILL_RADIUS_CLASS = "rounded-[var(--nest-radius,var(--pill-radius))]";
const ALLOWED_PILL_RADIUS_CLASSES = new Set([
  CANONICAL_PILL_RADIUS_CLASS,
  "rounded-[inherit]",
]);

interface PillPrimitiveSpec {
  readonly file: string;
  readonly slot?: string;
  readonly constName?: string;
  readonly excludedObjectKeys?: readonly string[];
}

const PILL_PRIMITIVE_SPECS: readonly PillPrimitiveSpec[] = [
  { file: "packages/ui/src/primitives/tag-pill.tsx", slot: "tag-pill" },
  { file: "packages/ui/src/primitives/tag-list.tsx", constName: "TAG_OVERFLOW_PILL_BASE_CLASS" },
  { file: "packages/ui/src/primitives/property-option-pill.tsx", slot: "property-option-pill" },
  { file: "packages/ui/src/primitives/filter-chip.tsx", slot: "filter-chip", excludedObjectKeys: ["rounded"] },
  { file: "packages/ui/src/primitives/domain-badges.tsx", slot: "ade-platform-badge" },
  { file: "packages/editor/src/core/AdeThreadChip.tsx", slot: "ade-thread-chip" },
];

function readOptionalFile(fullPath: string): string | null {
  return fs.existsSync(fullPath) ? fs.readFileSync(fullPath, "utf8") : null;
}

function unwrapTsExpression(node: ts.Expression): ts.Expression {
  let curr = node;
  while (
    ts.isParenthesizedExpression(curr) ||
    ts.isAsExpression(curr) ||
    ts.isSatisfiesExpression(curr)
  ) {
    curr = curr.expression;
  }
  return curr;
}

export function getStringLiteralValue(node: ts.Expression): string | null {
  const expr = unwrapTsExpression(node);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text;
  }
  return null;
}

function getPropertyNameText(name: ts.PropertyName): string | null {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    return getStringLiteralValue(name.expression);
  }
  return null;
}

export function collectTsNodeFragments(
  rootNode: ts.Node,
  sourceFile: ts.SourceFile,
  out: ScannedTsFragment[],
  options?: {
    readonly excludedObjectKeys?: ReadonlySet<string>;
    readonly onPropertyDecl?: (name: string) => void;
    readonly onSetPropertyCall?: (name: string) => void;
    readonly localBindings?: ReadonlyMap<string, ts.Expression>;
    readonly visitedBindings?: Set<string>;
  },
): void {
  const lineOf = (pos: number): number => sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
  const pushFragment = (text: string, pos: number): void => {
    out.push({ text, line: lineOf(pos) });
  };

  const visit = (node: ts.Node): void => {
    if (
      options?.onSetPropertyCall &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const firstArg = node.arguments[0];
      if (node.expression.name.text === "setProperty" && firstArg) {
        const keyLiteral = getStringLiteralValue(firstArg);
        if (keyLiteral && keyLiteral.startsWith("--")) {
          options.onSetPropertyCall(keyLiteral);
        }
      }
    }
    if (ts.isPropertyAssignment(node)) {
      const nameText = getPropertyNameText(node.name);
      if (nameText && nameText.startsWith("--")) {
        options?.onPropertyDecl?.(nameText);
      }
      if (nameText && options?.excludedObjectKeys?.has(nameText)) {
        return;
      }
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      pushFragment(node.text, node.getStart(sourceFile));
      return;
    }
    if (ts.isTemplateExpression(node)) {
      pushFragment(node.head.text, node.head.getStart(sourceFile));
      for (const span of node.templateSpans) {
        visit(span.expression);
        pushFragment(span.literal.text, span.literal.getStart(sourceFile));
      }
      return;
    }
    if (ts.isJsxText(node)) {
      pushFragment(node.text, node.getStart(sourceFile));
      return;
    }
    if (options?.localBindings && ts.isIdentifier(node)) {
      const binding = options.localBindings.get(node.text);
      if (binding && options.visitedBindings && !options.visitedBindings.has(node.text)) {
        options.visitedBindings.add(node.text);
        visit(binding);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(rootNode);
}

function isInsideAtRule(
  node: Node,
  expectedName: string,
  paramMatches?: (params: string) => boolean,
): boolean {
  let curr: Node | undefined = node.parent;
  const target = expectedName.toLowerCase();
  while (curr) {
    if (curr.type === "atrule" && "name" in curr && "params" in curr) {
      const name = typeof curr.name === "string" ? curr.name : "";
      const params = typeof curr.params === "string" ? curr.params : "";
      if (name.toLowerCase() === target && (!paramMatches || paramMatches(params))) {
        return true;
      }
    }
    curr = curr.parent;
  }
  return false;
}

function isInsideLayerComponents(node: Node): boolean {
  return isInsideAtRule(node, "layer", (params) =>
    params.split(",").some((part) => part.trim().toLowerCase() === "components"),
  );
}

function isDarkSelector(selector: string): boolean {
  return /(?:^|[^\w-])\.dark(?:[^\w-]|$)/.test(selector);
}

function collectLightDarkCustomProps(root: Root): { light: Set<string>; dark: Set<string> } {
  const light = new Set<string>();
  const dark = new Set<string>();
  root.walkRules((rule) => {
    if (isInsideAtRule(rule, "theme")) return;
    const hasDark = rule.selectors.some((sel) => isDarkSelector(sel));
    const hasLight = rule.selectors.some((sel) => !isDarkSelector(sel));
    for (const node of rule.nodes) {
      if (node.type !== "decl" || !node.prop.startsWith("--")) continue;
      if (hasLight) light.add(node.prop);
      if (hasDark) dark.add(node.prop);
    }
  });
  return { light, dark };
}

export function auditSemanticBoundaryTokens(
  tokensBaseRel: string,
  tokensBaseRoot: Root | null,
  controlUiRel: string,
  controlUiRoot: Root | null,
  errors: string[],
): void {
  const sources: ReadonlyArray<readonly [string, Root | null]> = [
    [tokensBaseRel, tokensBaseRoot],
    [controlUiRel, controlUiRoot],
  ];
  for (const [rel, root] of sources) {
    if (!root) continue;
    const { light, dark } = collectLightDarkCustomProps(root);
    for (const token of REQUIRED_SEMANTIC_BOUNDARY_TOKENS) {
      if (!light.has(token)) {
        errors.push(`${rel} is missing light-mode semantic boundary token: ${token}`);
      }
      if (!dark.has(token)) {
        errors.push(`${rel} is missing dark-mode semantic boundary token: ${token}`);
      }
    }
  }
}

export function auditPillRadiusAcrossSkins(
  repoRoot: string,
  controlUiRel: string,
  controlUiRoot: Root | null,
  skinRootsByFile: ReadonlyMap<string, Root>,
  parseCssRoot: (css: string, from: string, errors?: string[]) => Root | null,
  errors: string[],
): void {
  controlUiRoot?.walkDecls((decl) => {
    if (decl.prop.toLowerCase() === "--pill-radius") {
      errors.push(
        `${controlUiRel}:${decl.source?.start?.line ?? 1} must not declare --pill-radius; declare the default inside @layer components in packages/ui/src/control-ui/control-ui-base.css`,
      );
    }
  });

  const controlUiBaseRel = "packages/ui/src/control-ui/control-ui-base.css";
  const controlUiBaseCss = readOptionalFile(path.join(repoRoot, controlUiBaseRel));
  if (controlUiBaseCss === null) {
    errors.push(`Missing ${controlUiBaseRel} (required for layered --pill-radius default)`);
  } else {
    const baseRoot = parseCssRoot(controlUiBaseCss, controlUiBaseRel, errors);
    let layeredDefaultCount = 0;
    baseRoot?.walkDecls((decl) => {
      if (decl.prop.toLowerCase() !== "--pill-radius") return;
      if (!isInsideLayerComponents(decl)) {
        errors.push(
          `${controlUiBaseRel}:${decl.source?.start?.line ?? 1} declares --pill-radius outside @layer components`,
        );
      } else {
        layeredDefaultCount += 1;
      }
    });
    if (layeredDefaultCount === 0) {
      errors.push(`${controlUiBaseRel} is missing default --pill-radius inside @layer components`);
    }
  }

  const layeredCounts = new Map<string, number>();
  for (const [skinFile, skinRoot] of skinRootsByFile) {
    const skinId = path.posix
      .relative("packages/ui/src/vendor/skins", normalizePosixPath(skinFile))
      .split("/")[0];
    skinRoot.walkDecls((decl) => {
      if (decl.prop.toLowerCase() !== "--pill-radius") return;
      if (!isInsideLayerComponents(decl)) {
        errors.push(
          `${skinFile}:${decl.source?.start?.line ?? 1} declares --pill-radius outside @layer components; wrap it in @layer components for same-layer skin override`,
        );
      } else if (skinId) {
        layeredCounts.set(skinId, (layeredCounts.get(skinId) ?? 0) + 1);
      }
    });
  }

  for (const skinId of REQUIRED_CUSTOM_PILL_RADIUS_SKINS) {
    const count = layeredCounts.get(skinId) ?? 0;
    if (count === 0) {
      errors.push(
        `skin "${skinId}" is missing --pill-radius declaration inside @layer components`,
      );
    } else if (count > 1) {
      errors.push(
        `skin "${skinId}" declares ${count} layered --pill-radius overrides; keep exactly one`,
      );
    }
  }
}

function getJsxAttributeInitializer(
  node: ts.JsxOpeningLikeElement,
  attrName: string,
): ts.JsxAttributeValue | null {
  for (const prop of node.attributes.properties) {
    if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name) && prop.name.text === attrName) {
      return prop.initializer ?? null;
    }
  }
  return null;
}

function getJsxStringAttrValue(
  node: ts.JsxOpeningLikeElement,
  attrName: string,
): string | null {
  const init = getJsxAttributeInitializer(node, attrName);
  if (!init) return null;
  if (ts.isStringLiteral(init)) return init.text;
  if (ts.isJsxExpression(init) && init.expression) return getStringLiteralValue(init.expression);
  return null;
}

function stripTailwindVariants(token: string): string {
  let bracketDepth = 0;
  let lastColon = -1;
  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (ch === "[") bracketDepth += 1;
    else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
    else if (ch === ":" && bracketDepth === 0) lastColon = i;
  }
  const base = lastColon >= 0 ? token.slice(lastColon + 1) : token;
  return base.endsWith("!") ? base.slice(0, -1) : base;
}

function collectPillTargets(
  sourceFile: ts.SourceFile,
  spec: PillPrimitiveSpec,
  localBindings: ReadonlyMap<string, ts.Expression>,
): Array<{ readonly label: string; readonly expr: ts.Expression }> {
  const targets: Array<{ readonly label: string; readonly expr: ts.Expression }> = [];
  if (spec.constName) {
    const expr = localBindings.get(spec.constName);
    if (expr) targets.push({ label: spec.constName, expr });
    return targets;
  }
  if (!spec.slot) return targets;
  const visit = (node: ts.Node): void => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      getJsxStringAttrValue(node, "data-slot") === spec.slot
    ) {
      const classInit = getJsxAttributeInitializer(node, "className");
      if (classInit && ts.isStringLiteral(classInit)) {
        targets.push({ label: `data-slot="${spec.slot}"`, expr: classInit });
      } else if (classInit && ts.isJsxExpression(classInit) && classInit.expression) {
        targets.push({ label: `data-slot="${spec.slot}"`, expr: classInit.expression });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return targets;
}

function validatePillTargetFragments(
  file: string,
  targetLabel: string,
  fragments: readonly ScannedTsFragment[],
  errors: string[],
): void {
  let hasCanonicalRadius = false;
  let hasBaseBorder = false;

  for (const fragment of fragments) {
    for (const rawToken of fragment.text.split(/\s+/)) {
      if (!rawToken) continue;
      const base = stripTailwindVariants(rawToken);
      if (base === CANONICAL_PILL_RADIUS_CLASS) hasCanonicalRadius = true;
      if (base === "border") hasBaseBorder = true;

      if (base === "border-0" || base === "border-none") {
        errors.push(
          `${file}:${fragment.line} pill primitive ${targetLabel} uses "${rawToken}"; keep a stable 1px border`,
        );
      } else if (
        (base === "rounded" || base.startsWith("rounded-")) &&
        !ALLOWED_PILL_RADIUS_CLASSES.has(base)
      ) {
        errors.push(
          `${file}:${fragment.line} pill primitive ${targetLabel} uses forbidden radius class "${rawToken}"; use ${CANONICAL_PILL_RADIUS_CLASS}`,
        );
      }
    }
  }

  if (!hasCanonicalRadius) {
    errors.push(
      `${file} pill primitive ${targetLabel} is missing ${CANONICAL_PILL_RADIUS_CLASS}`,
    );
  }
  if (!hasBaseBorder) {
    errors.push(
      `${file} pill primitive ${targetLabel} is missing standalone 1px "border" class`,
    );
  }
}

export function auditPillPrimitives(repoRoot: string, errors: string[]): void {
  for (const spec of PILL_PRIMITIVE_SPECS) {
    const rawContent = readOptionalFile(path.join(repoRoot, spec.file));
    if (rawContent === null) {
      errors.push(`Missing allowlisted pill primitive file: ${spec.file}`);
      continue;
    }
    const scriptKind = spec.file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sourceFile = ts.createSourceFile(spec.file, rawContent, ts.ScriptTarget.Latest, true, scriptKind);
    const localBindings = new Map<string, ts.Expression>();
    const indexBindings = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        localBindings.set(node.name.text, node.initializer);
      }
      ts.forEachChild(node, indexBindings);
    };
    indexBindings(sourceFile);

    const targets = collectPillTargets(sourceFile, spec, localBindings);
    if (targets.length === 0) {
      errors.push(
        `${spec.file}: could not locate pill target ${spec.constName ?? `data-slot="${spec.slot}"`}`,
      );
      continue;
    }

    const excludedObjectKeys = new Set(spec.excludedObjectKeys ?? []);
    for (const target of targets) {
      const fragments: ScannedTsFragment[] = [];
      collectTsNodeFragments(target.expr, sourceFile, fragments, {
        excludedObjectKeys,
        localBindings,
        visitedBindings: new Set<string>(),
      });
      validatePillTargetFragments(spec.file, target.label, fragments, errors);
    }
  }
}
