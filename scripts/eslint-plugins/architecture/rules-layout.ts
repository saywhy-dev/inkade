import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import {
  getContextFilename,
  getStaticAttrStrings,
  isTestFilePath,
  normalizePath,
} from "./ast-utils.ts";

const SPLIT_PANE_PATH_RE =
  /(?:apps\/web\/src\/features\/(?:inbox|tasks|library|threads|spaces|projects|docs|daily|shell)\/|apps\/web\/src\/components\/shell\/|packages\/editor\/src\/outline\/)/;

function collectClassStrings(expr: AstNodeLike | null | undefined, out: string[]): void {
  if (!expr) return;
  if (expr.type === "Literal" && typeof expr.value === "string") {
    out.push(expr.value);
    return;
  }
  if (expr.type === "TemplateLiteral") {
    const expressions = expr.expressions as AstNodeLike[] | undefined;
    const quasis = expr.quasis as AstNodeLike[] | undefined;
    if ((expressions?.length ?? 0) === 0 && quasis) {
      out.push(
        quasis
          .map((q) => {
            const value = q.value as { cooked?: string; raw?: string } | undefined;
            return value?.cooked ?? value?.raw ?? "";
          })
          .join(""),
      );
    }
    return;
  }
  if (expr.type === "ConditionalExpression") {
    collectClassStrings(expr.consequent as AstNodeLike | undefined, out);
    collectClassStrings(expr.alternate as AstNodeLike | undefined, out);
    return;
  }
  if (expr.type === "LogicalExpression") {
    collectClassStrings(expr.left as AstNodeLike | undefined, out);
    collectClassStrings(expr.right as AstNodeLike | undefined, out);
    return;
  }
  if (
    expr.type === "TSAsExpression" ||
    expr.type === "TSSatisfiesExpression" ||
    expr.type === "TSNonNullExpression" ||
    expr.type === "ParenthesizedExpression"
  ) {
    collectClassStrings(expr.expression as AstNodeLike | undefined, out);
    return;
  }
  if (expr.type === "CallExpression") {
    for (const arg of (expr.arguments as readonly AstNodeLike[] | undefined) ?? []) {
      collectClassStrings(arg, out);
    }
  }
}

function getClassNameStrings(openingEl: AstNodeLike): string[] {
  const values: string[] = [];
  for (const attr of (openingEl.attributes as AstNodeLike[] | undefined) ?? []) {
    const nameNode = attr.name as AstNodeLike | undefined;
    if (attr.type !== "JSXAttribute" || nameNode?.name !== "className") continue;
    const valueNode = attr.value as AstNodeLike | undefined;
    if (valueNode?.type === "JSXExpressionContainer") {
      collectClassStrings(valueNode.expression as AstNodeLike | undefined, values);
    } else if (valueNode?.type === "Literal" && typeof valueNode.value === "string") {
      values.push(valueNode.value);
    }
  }
  return values;
}

function getOpeningName(openingEl: AstNodeLike): string {
  const name = openingEl.name as AstNodeLike | undefined;
  if (name?.type === "JSXIdentifier" && typeof name.name === "string") return name.name;
  if (name?.type === "JSXMemberExpression") {
    const property = name.property as AstNodeLike | undefined;
    if (property?.type === "JSXIdentifier" && typeof property.name === "string") return property.name;
  }
  return "";
}

function hasHeaderMarker(openingEl: AstNodeLike, classStrings: readonly string[]): boolean {
  if (getOpeningName(openingEl) === "header") return true;
  if (classStrings.some((value) => /(?:^|\s)(?:pane-header|detail-header|toolbar)(?:\s|$)/i.test(value))) {
    return true;
  }
  return getStaticAttrStrings(openingEl, "data-slot").some((value) =>
    /(?:^|[-_])(?:pane-)?header(?:$|[-_])|toolbar/i.test(value),
  );
}

function hasToken(classStrings: readonly string[], token: RegExp): boolean {
  return classStrings.some((value) => token.test(value));
}



const RAW_MEDIA_BREAKPOINT_RE =
  /\b(?:min|max)-(?:device-)?width\s*:\s*\d+(?:\.\d+)?px\b|\bwidth\s*[<>]=?\s*\d+(?:\.\d+)?px\b/i;

function getCalleeName(callee: AstNodeLike | undefined): string {
  if (!callee) return "";
  if (callee.type === "Identifier" && typeof callee.name === "string") return callee.name;
  if (callee.type === "MemberExpression") {
    const property = callee.property as AstNodeLike | undefined;
    const object = callee.object as AstNodeLike | undefined;
    if (property?.type === "Identifier" && typeof property.name === "string") {
      if (property.name !== "matchMedia") return "";
      if (object?.type === "Identifier" && (object.name === "window" || object.name === "globalThis")) {
        return "matchMedia";
      }
    }
  }
  return "";
}

function collectStaticStrings(expr: AstNodeLike | null | undefined, out: string[]): void {
  if (!expr) return;
  if (expr.type === "Literal" && typeof expr.value === "string") {
    out.push(expr.value);
    return;
  }
  if (expr.type === "TemplateLiteral") {
    const expressions = expr.expressions as AstNodeLike[] | undefined;
    const quasis = expr.quasis as AstNodeLike[] | undefined;
    if ((expressions?.length ?? 0) === 0 && quasis) {
      out.push(
        quasis
          .map((q) => {
            const value = q.value as { cooked?: string; raw?: string } | undefined;
            return value?.cooked ?? value?.raw ?? "";
          })
          .join(""),
      );
    }
  }
}

export const layoutRules: Record<string, EslintRuleModule> = {
  "no-ad-hoc-pane-header": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow hand-rolled wrapping pane headers; split-pane headers must use <PaneHeader> so sibling seams stay at 40px and never grow via flex-wrap/padding.",
      },
      schema: [],
      messages: {
        adHocPaneHeader:
          "Hand-rolled wrapping pane header detected (border-b + flex-wrap + py-2/py-2.5/min-h-11). Use <PaneHeader> from @inkade/ui so sibling pane seams stay 40px and a single row.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (!normalized.endsWith(".tsx") || isTestFilePath(normalized)) return {};
      if (!SPLIT_PANE_PATH_RE.test(normalized)) return {};

      return {
        JSXOpeningElement(node: AstNodeLike) {
          if (getStaticAttrStrings(node, "data-pane-header").length > 0) return;
          const classStrings = getClassNameStrings(node);
          if (!hasHeaderMarker(node, classStrings)) return;

          const wraps = hasToken(classStrings, /(?:^|\s)flex-wrap(?:\s|$)/);
          const divider = hasToken(classStrings, /(?:^|\s)border-b(?:\s|$)/);
          const grows = hasToken(
            classStrings,
            /(?:^|\s)(?:py-2(?:\.5)?|min-h-11)(?:\s|$)/,
          );
          if (!wraps || !divider || !grows) return;

          context.report({ node, messageId: "adHocPaneHeader" });
        },
      };
    },
  },
  "no-raw-media-breakpoints": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow hardcoded pixel media-query thresholds in useMediaQuery/matchMedia; consume INKADE_MEDIA_QUERIES from @inkade/ui instead.",
      },
      schema: [],
      messages: {
        rawMediaBreakpoint:
          "Raw media-query breakpoint detected. Use a shared INKADE_MEDIA_QUERIES entry from @inkade/ui instead of hardcoding pixel thresholds.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestFilePath(normalized)) return {};
      if (!/(?:^|\/)(?:apps|packages)\//.test(normalized)) return {};

      return {
        CallExpression(node: AstNodeLike) {
          const calleeName = getCalleeName(node.callee as AstNodeLike | undefined);
          if (calleeName !== "useMediaQuery" && calleeName !== "matchMedia") return;
          const args = (node.arguments as AstNodeLike[] | undefined) ?? [];
          const firstArg = args[0];
          if (!firstArg) return;
          const strings: string[] = [];
          collectStaticStrings(firstArg, strings);
          if (!strings.some((value) => RAW_MEDIA_BREAKPOINT_RE.test(value))) return;
          context.report({ node, messageId: "rawMediaBreakpoint" });
        },
      };
    },
  },
};
