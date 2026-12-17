import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import {
  getContextFilename,
  getObjectPropertyName,
  isTestFilePath,
  normalizePath,
  unwrapExpr,
} from "./ast-utils.ts";

const RAW_MOBILE_PRIMITIVE_REPLACEMENTS: Readonly<Record<string, string>> = {
  TextInput: "MobileInput or MobileSearchInput from src/components/native",
  Switch: "MobileSwitch from src/components/native",
  Alert: "ConfirmActionSheet or ToastHost",
  Modal: "MobileBottomSheet or ConfirmActionSheet from src/components/native",
};

const ALLOWED_RAW_MOBILE_PRIMITIVE_FILES: Readonly<Record<string, readonly string[]>> = {
  TextInput: [
    "/apps/mobile/src/components/native/MobileInput.tsx",
    "/apps/mobile/src/components/native/MobileSearchInput.tsx",
  ],
  Switch: ["/apps/mobile/src/components/native/MobileSwitch.tsx"],
  Modal: ["/apps/mobile/src/components/native/MobileBottomSheet.tsx"],
};

function isAllowedRawPrimitiveInFile(normalizedPath: string, primitiveName: string): boolean {
  const allowedSuffixes = ALLOWED_RAW_MOBILE_PRIMITIVE_FILES[primitiveName];
  return allowedSuffixes ? allowedSuffixes.some((suffix) => normalizedPath.endsWith(suffix)) : false;
}

const RGBA_LITERAL_RE = /\brgba?\(\s*\d+/i;

const HEX_LONG_RE = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const HEX_SHORT_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4})$/;
const HEX_UNIFORM_SHORT_RE = /^#([0-9a-fA-F])\1{2,3}$/i;
const COLOR_CONTEXT_NAME_RE =
  /color|background|border|tint|shadow|fill|stroke|surface|rim|hairline|badge|dot|track|thumb|palette|theme|accent|style/i;
const ROW_STYLE_ATTRS = new Set([
  "style",
  "containerStyle",
  "contentContainerStyle",
  "rowStyle",
  "wrapperStyle",
]);

function isTestOrHarnessPath(normalizedPath: string): boolean {
  return (
    isTestFilePath(normalizedPath) ||
    /(?:^|\/)(?:test-utils|__tests__|__mocks__)\//.test(normalizedPath)
  );
}

function getStaticTemplateString(node: AstNodeLike): string | null {
  if (node.type !== "TemplateLiteral") return null;
  const exprs = (node.expressions as unknown[] | undefined) ?? [];
  if (exprs.length > 0) return null;
  const quasis = (node.quasis as readonly AstNodeLike[] | undefined) ?? [];
  return quasis
    .map((q) => String((q.value as { cooked?: string; raw?: string } | undefined)?.cooked ?? ""))
    .join("");
}

function resolveKeyName(expr: AstNodeLike | null | undefined, computed: boolean): string {
  const target = unwrapExpr(expr);
  if (!target) return "";
  if (!computed && target.type === "Identifier" && typeof target.name === "string") {
    return target.name;
  }
  if (target.type === "Literal" && typeof target.value === "string") {
    return target.value;
  }
  return computed ? (getStaticTemplateString(target) ?? "") : "";
}

function getJsxOpeningTagName(openingEl: AstNodeLike | null | undefined): string {
  if (!openingEl) return "";
  const rawName = openingEl.name as AstNodeLike | undefined;
  if (rawName?.type === "JSXIdentifier" && typeof rawName.name === "string") {
    return rawName.name;
  }
  if (rawName?.type === "JSXMemberExpression") {
    const prop = rawName.property as AstNodeLike | undefined;
    if (prop?.type === "JSXIdentifier" && typeof prop.name === "string") {
      return prop.name;
    }
  }
  return "";
}

function isRequireReactNativeCall(expr: AstNodeLike | null | undefined): boolean {
  const target = unwrapExpr(expr);
  if (target?.type !== "CallExpression") return false;
  const callee = unwrapExpr(target.callee as AstNodeLike | undefined);
  if (callee?.type !== "Identifier" || callee.name !== "require") return false;
  const args = (target.arguments as readonly AstNodeLike[] | undefined) ?? [];
  const first = unwrapExpr(args[0]);
  return first?.type === "Literal" && first.value === "react-native";
}

function isNegativeNumericExpr(expr: AstNodeLike | null | undefined): boolean {
  const target = unwrapExpr(expr);
  if (!target) return false;
  if (target.type === "Literal" && typeof target.value === "number") {
    return target.value < 0;
  }
  if (target.type === "UnaryExpression" && target.operator === "-") {
    const arg = unwrapExpr(target.argument as AstNodeLike | undefined);
    if (!arg) return false;
    if (arg.type === "Literal" && typeof arg.value === "number") {
      return arg.value > 0;
    }
    return true;
  }
  if (target.type === "BinaryExpression") {
    const left = unwrapExpr(target.left as AstNodeLike | undefined);
    if (
      target.operator === "-" &&
      left?.type === "Literal" &&
      left.value === 0
    ) {
      return true;
    }
    if (target.operator === "*" && isNegativeNumericExpr(left)) {
      return true;
    }
  }
  return false;
}

function isStyleSheetCreateCall(expr: AstNodeLike | null | undefined): AstNodeLike | null {
  const target = unwrapExpr(expr);
  if (target?.type !== "CallExpression") return null;
  const callee = unwrapExpr(target.callee as AstNodeLike | undefined);
  if (callee?.type !== "MemberExpression" || callee.computed) return null;
  const obj = unwrapExpr(callee.object as AstNodeLike | undefined);
  const prop = callee.property as AstNodeLike | undefined;
  if (
    obj?.type === "Identifier" &&
    obj.name === "StyleSheet" &&
    prop?.type === "Identifier" &&
    prop.name === "create"
  ) {
    const args = (target.arguments as readonly AstNodeLike[] | undefined) ?? [];
    const arg0 = unwrapExpr(args[0]);
    return arg0?.type === "ObjectExpression" ? arg0 : null;
  }
  return null;
}

function findNegativeMarginPropsInObject(
  objExpr: AstNodeLike,
  out: Set<AstNodeLike>,
): void {
  for (const prop of (objExpr.properties as readonly AstNodeLike[] | undefined) ?? []) {
    if (prop.type !== "Property") continue;
    const keyName = resolveKeyName(prop.key as AstNodeLike | undefined, Boolean(prop.computed));
    if (keyName === "marginHorizontal" && isNegativeNumericExpr(prop.value as AstNodeLike | undefined)) {
      out.add(prop);
    }
  }
}

function collectNegativeMarginPropsFromStyleExpr(
  expr: AstNodeLike | null | undefined,
  styleTables: ReadonlyMap<string, ReadonlyMap<string, AstNodeLike>>,
  localStyleObjects: ReadonlyMap<string, AstNodeLike>,
  out: Set<AstNodeLike>,
  visited: Set<AstNodeLike>,
): void {
  const target = unwrapExpr(expr);
  if (!target || visited.has(target)) return;
  visited.add(target);

  if (target.type === "ObjectExpression") {
    findNegativeMarginPropsInObject(target, out);
    return;
  }
  if (target.type === "ArrayExpression") {
    for (const el of (target.elements as readonly (AstNodeLike | null)[] | undefined) ?? []) {
      if (el) {
        collectNegativeMarginPropsFromStyleExpr(el, styleTables, localStyleObjects, out, visited);
      }
    }
    return;
  }
  if (target.type === "ConditionalExpression") {
    collectNegativeMarginPropsFromStyleExpr(
      target.consequent as AstNodeLike | undefined,
      styleTables,
      localStyleObjects,
      out,
      visited,
    );
    collectNegativeMarginPropsFromStyleExpr(
      target.alternate as AstNodeLike | undefined,
      styleTables,
      localStyleObjects,
      out,
      visited,
    );
    return;
  }
  if (target.type === "LogicalExpression") {
    collectNegativeMarginPropsFromStyleExpr(
      target.left as AstNodeLike | undefined,
      styleTables,
      localStyleObjects,
      out,
      visited,
    );
    collectNegativeMarginPropsFromStyleExpr(
      target.right as AstNodeLike | undefined,
      styleTables,
      localStyleObjects,
      out,
      visited,
    );
    return;
  }
  if (target.type === "MemberExpression") {
    const obj = unwrapExpr(target.object as AstNodeLike | undefined);
    const keyName = resolveKeyName(target.property as AstNodeLike | undefined, Boolean(target.computed));
    if (obj?.type === "Identifier" && typeof obj.name === "string" && keyName) {
      const styleObj = styleTables.get(obj.name)?.get(keyName);
      if (styleObj) findNegativeMarginPropsInObject(styleObj, out);
    }
    return;
  }
  if (target.type === "Identifier" && typeof target.name === "string") {
    const styleObj = localStyleObjects.get(target.name);
    if (styleObj) findNegativeMarginPropsInObject(styleObj, out);
  }
}

function astSubtreeContainsMobileRow(
  node: AstNodeLike | null | undefined,
  cache: Map<AstNodeLike, boolean>,
): boolean {
  if (!node) return false;
  const cached = cache.get(node);
  if (cached !== undefined) return cached;

  let found = false;
  if (node.type === "JSXElement") {
    const opening = node.openingElement as AstNodeLike | undefined;
    if (getJsxOpeningTagName(opening) === "MobileRow") {
      cache.set(node, true);
      return true;
    }
    for (const child of (node.children as readonly AstNodeLike[] | undefined) ?? []) {
      if (astSubtreeContainsMobileRow(child, cache)) {
        found = true;
        break;
      }
    }
  } else if (node.type === "JSXFragment") {
    for (const child of (node.children as readonly AstNodeLike[] | undefined) ?? []) {
      if (astSubtreeContainsMobileRow(child, cache)) {
        found = true;
        break;
      }
    }
  } else if (node.type === "JSXExpressionContainer") {
    found = astSubtreeContainsMobileRow(node.expression as AstNodeLike | undefined, cache);
  } else if (node.type === "ConditionalExpression") {
    found =
      astSubtreeContainsMobileRow(node.consequent as AstNodeLike | undefined, cache) ||
      astSubtreeContainsMobileRow(node.alternate as AstNodeLike | undefined, cache);
  } else if (node.type === "LogicalExpression") {
    found =
      astSubtreeContainsMobileRow(node.left as AstNodeLike | undefined, cache) ||
      astSubtreeContainsMobileRow(node.right as AstNodeLike | undefined, cache);
  } else if (node.type === "ArrayExpression") {
    for (const el of (node.elements as readonly (AstNodeLike | null)[] | undefined) ?? []) {
      if (astSubtreeContainsMobileRow(el, cache)) {
        found = true;
        break;
      }
    }
  }
  cache.set(node, found);
  return found;
}

function isInColorContext(node: AstNodeLike): boolean {
  let curr: AstNodeLike | null | undefined = node.parent;
  let steps = 0;
  while (curr && steps < 4) {
    if (curr.type === "Property") {
      const propName = getObjectPropertyName(curr) ?? "";
      if (COLOR_CONTEXT_NAME_RE.test(propName)) return true;
    }
    if (curr.type === "JSXAttribute") {
      const attrName = (curr.name as AstNodeLike | undefined)?.name;
      if (typeof attrName === "string" && COLOR_CONTEXT_NAME_RE.test(attrName)) return true;
    }
    if (curr.type === "VariableDeclarator") {
      const id = curr.id as AstNodeLike | undefined;
      if (id?.type === "Identifier" && typeof id.name === "string" && COLOR_CONTEXT_NAME_RE.test(id.name)) {
        return true;
      }
    }
    curr = curr.parent;
    steps += 1;
  }
  return false;
}

function isHardcodedHexColorLiteral(raw: string, inColorContext: boolean): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("#")) return false;
  if (HEX_LONG_RE.test(trimmed)) return true;
  if (!HEX_SHORT_RE.test(trimmed)) return false;
  return inColorContext || /\d/.test(trimmed) || HEX_UNIFORM_SHORT_RE.test(trimmed);
}

export const mobilePrimitiveRules: Record<string, EslintRuleModule> = {
  "no-raw-mobile-primitives": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow direct TextInput, Switch, Alert, and Modal runtime imports from react-native in Mobile app/src UI layers outside canonical primitive wrappers (tests exempt).",
      },
      schema: [],
      messages: {
        rawMobilePrimitive:
          "Do not import raw '{{name}}' from react-native in Mobile UI/app modules; use {{replacement}} instead.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      const inScope =
        /(?:^|\/)apps\/mobile\/(?:src\/(?:features|components|lib|shell|capture|editor)|app)\/.*\.(?:ts|tsx)$/.test(
          normalized,
        ) && !isTestOrHarnessPath(normalized);
      if (!inScope) return {};

      const rnNamespaces = new Set<string>();
      const reportIfForbidden = (node: AstNodeLike, primitiveName: string): void => {
        const replacement = RAW_MOBILE_PRIMITIVE_REPLACEMENTS[primitiveName];
        if (!replacement || isAllowedRawPrimitiveInFile(normalized, primitiveName)) return;
        context.report({
          node,
          messageId: "rawMobilePrimitive",
          data: { name: primitiveName, replacement },
        });
      };

      return {
        ImportDeclaration(node: AstNodeLike) {
          if (node.importKind === "type") return;
          const source = node.source as AstNodeLike | undefined;
          if (source?.value !== "react-native") return;
          for (const spec of (node.specifiers as readonly AstNodeLike[] | undefined) ?? []) {
            if (spec.type === "ImportNamespaceSpecifier") {
              const local = spec.local as AstNodeLike | undefined;
              if (typeof local?.name === "string") rnNamespaces.add(local.name);
              continue;
            }
            if (spec.type !== "ImportSpecifier" || spec.importKind === "type") continue;
            const imported = spec.imported as AstNodeLike | undefined;
            const importedName = typeof imported?.name === "string" ? imported.name : "";
            reportIfForbidden(spec, importedName);
          }
        },
        VariableDeclarator(node: AstNodeLike) {
          if (!isRequireReactNativeCall(node.init as AstNodeLike | undefined)) return;
          const id = node.id as AstNodeLike | undefined;
          if (id?.type === "Identifier" && typeof id.name === "string") {
            rnNamespaces.add(id.name);
            return;
          }
          if (id?.type !== "ObjectPattern") return;
          for (const prop of (id.properties as readonly AstNodeLike[] | undefined) ?? []) {
            if (prop.type !== "Property") continue;
            const keyName = resolveKeyName(prop.key as AstNodeLike | undefined, Boolean(prop.computed));
            reportIfForbidden(prop, keyName);
          }
        },
        MemberExpression(node: AstNodeLike) {
          if (node.computed) return;
          const obj = unwrapExpr(node.object as AstNodeLike | undefined);
          const prop = node.property as AstNodeLike | undefined;
          if (
            obj?.type !== "Identifier" ||
            typeof obj.name !== "string" ||
            !rnNamespaces.has(obj.name) ||
            prop?.type !== "Identifier" ||
            typeof prop.name !== "string"
          ) {
            return;
          }
          reportIfForbidden(node, prop.name);
        },
        JSXMemberExpression(node: AstNodeLike) {
          const obj = node.object as AstNodeLike | undefined;
          const prop = node.property as AstNodeLike | undefined;
          if (
            obj?.type !== "JSXIdentifier" ||
            typeof obj.name !== "string" ||
            !rnNamespaces.has(obj.name) ||
            prop?.type !== "JSXIdentifier" ||
            typeof prop.name !== "string"
          ) {
            return;
          }
          reportIfForbidden(node, prop.name);
        },
      };
    },
  },

  "no-mobile-negative-row-margin": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow negative marginHorizontal overrides on or around MobileRow; use MobileRow inset='none'|'screen' instead.",
      },
      schema: [],
      messages: {
        negativeRowMargin:
          "Do not apply negative marginHorizontal around MobileRow; use MobileRow inset='none' | 'screen' or parent padding instead.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      const inScope =
        /(?:^|\/)apps\/mobile\/(?:src\/(?:features|components|lib|shell|capture|editor)|app)\/.*\.(?:ts|tsx)$/.test(
          normalized,
        ) && !isTestOrHarnessPath(normalized);
      if (!inScope) return {};

      const isMobileRowImpl = normalized.endsWith("/apps/mobile/src/components/native/MobileRow.tsx");
      const styleTables = new Map<string, Map<string, AstNodeLike>>();
      const localStyleObjects = new Map<string, AstNodeLike>();
      const jsxElements: AstNodeLike[] = [];
      const allObjects: AstNodeLike[] = [];

      return {
        VariableDeclarator(node: AstNodeLike) {
          const id = node.id as AstNodeLike | undefined;
          if (id?.type !== "Identifier" || typeof id.name !== "string") return;
          const init = unwrapExpr(node.init as AstNodeLike | undefined);
          if (!init) return;
          if (init.type === "ObjectExpression") {
            localStyleObjects.set(id.name, init);
            return;
          }
          const sheetObj = isStyleSheetCreateCall(init);
          if (!sheetObj) return;
          const table = new Map<string, AstNodeLike>();
          for (const prop of (sheetObj.properties as readonly AstNodeLike[] | undefined) ?? []) {
            if (prop.type !== "Property") continue;
            const keyName = resolveKeyName(prop.key as AstNodeLike | undefined, Boolean(prop.computed));
            const val = unwrapExpr(prop.value as AstNodeLike | undefined);
            if (keyName && val?.type === "ObjectExpression") {
              table.set(keyName, val);
            }
          }
          styleTables.set(id.name, table);
        },
        JSXElement(node: AstNodeLike) {
          jsxElements.push(node);
        },
        ObjectExpression(node: AstNodeLike) {
          if (isMobileRowImpl) allObjects.push(node);
        },
        "Program:exit"() {
          const violations = new Set<AstNodeLike>();
          const rowCache = new Map<AstNodeLike, boolean>();
          const visitedExprs = new Set<AstNodeLike>();

          if (isMobileRowImpl) {
            for (const obj of allObjects) findNegativeMarginPropsInObject(obj, violations);
          }

          for (const el of jsxElements) {
            if (!astSubtreeContainsMobileRow(el, rowCache)) continue;
            const opening = el.openingElement as AstNodeLike | undefined;
            for (const attr of (opening?.attributes as readonly AstNodeLike[] | undefined) ?? []) {
              if (attr.type !== "JSXAttribute") continue;
              const attrName = (attr.name as AstNodeLike | undefined)?.name;
              if (typeof attrName !== "string" || !ROW_STYLE_ATTRS.has(attrName)) continue;
              const val = attr.value as AstNodeLike | undefined;
              if (val?.type === "JSXExpressionContainer") {
                collectNegativeMarginPropsFromStyleExpr(
                  val.expression as AstNodeLike | undefined,
                  styleTables,
                  localStyleObjects,
                  violations,
                  visitedExprs,
                );
              }
            }
          }

          for (const prop of violations) {
            context.report({ node: prop, messageId: "negativeRowMargin" });
          }
        },
      };
    },
  },

  "no-mobile-hardcoded-hex": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow hardcoded hex color literals in Mobile feature/shell/app UI outside apps/mobile/src/theme/** (tests exempt).",
      },
      schema: [],
      messages: {
        hardcodedMobileHex:
          "Do not hardcode hex color '{{hex}}' outside apps/mobile/src/theme/**; read semantic colors from useMobileTheme() or theme/tokens.ts.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (
        isTestOrHarnessPath(normalized) ||
        /(?:^|\/)apps\/mobile\/src\/theme\//.test(normalized)
      ) {
        return {};
      }
      const inScope =
        /(?:^|\/)apps\/mobile\/(?:src\/(?:features|components|shell|capture|lib)|app)\/.*\.(?:ts|tsx)$/.test(
          normalized,
        );
      if (!inScope) return {};

      const checkHex = (node: AstNodeLike, value: string): void => {
        if (isHardcodedHexColorLiteral(value, isInColorContext(node))) {
          context.report({
            node,
            messageId: "hardcodedMobileHex",
            data: { hex: value.trim() },
          });
        }
      };

      return {
        Literal(node: AstNodeLike) {
          if (typeof node.value === "string") {
            checkHex(node, node.value);
          }
        },
        TemplateLiteral(node: AstNodeLike) {
          const text = getStaticTemplateString(node);
          if (text !== null) {
            checkHex(node, text);
          }
        },
      };
    },
  },

  "no-mobile-hardcoded-rgba": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow hardcoded rgb()/rgba() color literals in Mobile UI/lib/app files outside apps/mobile/src/theme/** (tests exempt).",
      },
      schema: [],
      messages: {
        hardcodedMobileRgba:
          "Do not hardcode rgba()/rgb() color '{{rgba}}' outside apps/mobile/src/theme/**; read semantic colors from useMobileTheme() or theme/tokens.ts.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (
        isTestOrHarnessPath(normalized) ||
        /(?:^|\/)apps\/mobile\/src\/theme\//.test(normalized)
      ) {
        return {};
      }
      const inScope =
        /(?:^|\/)apps\/mobile\/(?:src\/(?:features|components|shell|capture|lib)|app)\/.*\.(?:ts|tsx)$/.test(
          normalized,
        );
      if (!inScope) return {};

      const checkRgba = (node: AstNodeLike, value: string): void => {
        const trimmed = value.trim();
        if (RGBA_LITERAL_RE.test(trimmed)) {
          context.report({
            node,
            messageId: "hardcodedMobileRgba",
            data: { rgba: trimmed },
          });
        }
      };

      return {
        Literal(node: AstNodeLike) {
          if (typeof node.value === "string") {
            checkRgba(node, node.value);
          }
        },
        TemplateLiteral(node: AstNodeLike) {
          const text = getStaticTemplateString(node);
          if (text !== null) {
            checkRgba(node, text);
          }
        },
      };
    },
  },
};
