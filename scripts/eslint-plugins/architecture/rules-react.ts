import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import {
  getContextFilename,
  getContextSourceCode,
  getJsxAttr,
  getObjectPropertyName,
  getStaticAttrStrings,
  isTestFilePath,
  normalizePath,
} from "./ast-utils.ts";

const ALLOCATING_ARRAY_METHODS = new Set([
  "map",
  "filter",
  "slice",
  "concat",
  "flat",
  "flatMap",
  "toSorted",
  "toReversed",
  "from",
  "values",
  "keys",
  "entries",
]);

const FORBIDDEN_PICKER_TYPES = new Set([
  "date",
  "time",
  "datetime-local",
  "month",
  "week",
  "color",
]);

const INLINE_CANVAS_INPUT_ALLOWLIST = [
  "/packages/editor/src/article/node-views/ToggleNodeView.tsx",
  "/packages/editor/src/article/node-views/ImageNodeView.tsx",
] as const;

function isCanvasWidthExpr(node: AstNodeLike | null | undefined): boolean {
  if (!node) return false;
  if (node.type === "Identifier") {
    return node.name === "canvasWidth" || node.name === "workspaceCanvasWidth";
  }
  if (node.type === "MemberExpression" && !node.computed) {
    const prop = node.property as AstNodeLike | undefined;
    if (prop?.type === "Identifier") {
      return prop.name === "canvasWidth" || prop.name === "workspaceCanvasWidth";
    }
  }
  return false;
}

function isUnstableReactTableExpr(expr: AstNodeLike | null | undefined): boolean {
  if (!expr) return false;
  if (
    expr.type === "TSAsExpression" ||
    expr.type === "TSSatisfiesExpression" ||
    expr.type === "TSNonNullExpression"
  ) {
    return isUnstableReactTableExpr(expr.expression as AstNodeLike | undefined);
  }
  if (expr.type === "ArrayExpression" || expr.type === "ObjectExpression") {
    return true;
  }
  if (expr.type === "LogicalExpression") {
    return (
      isUnstableReactTableExpr(expr.left as AstNodeLike | undefined) ||
      isUnstableReactTableExpr(expr.right as AstNodeLike | undefined)
    );
  }
  if (expr.type === "ConditionalExpression") {
    return (
      isUnstableReactTableExpr(expr.consequent as AstNodeLike | undefined) ||
      isUnstableReactTableExpr(expr.alternate as AstNodeLike | undefined)
    );
  }
  if (expr.type === "CallExpression") {
    const callee = expr.callee as AstNodeLike | undefined;
    const prop = callee?.property as AstNodeLike | undefined;
    if (
      callee?.type === "MemberExpression" &&
      prop?.type === "Identifier" &&
      typeof prop.name === "string" &&
      ALLOCATING_ARRAY_METHODS.has(prop.name)
    ) {
      return true;
    }
  }
  return false;
}

export const reactRules: Record<string, EslintRuleModule> = {
  "no-canvas-width-on-split": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow hand-rolled canvasWidth max-w-* classes or wrapping MasterListPane split views with workspaceCanvasWidth; require WidthScope via resolveWidthContainerClass.",
      },
      schema: [],
      messages: {
        noHandRolledCanvasWidth:
          "Do not hand-roll canvasWidth max-w-* classes or apply workspaceCanvasWidth directly on split-pane/board views. Use resolveWidthContainerClass(scope: WidthScope) from apps/web/src/features/shell/geometry.ts.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (!normalized.endsWith(".tsx") && !normalized.endsWith(".ts")) {
        return {};
      }
      if (normalized.endsWith("/features/shell/geometry.ts") || isTestFilePath(normalized)) {
        return {};
      }

      const sourceCode = getContextSourceCode(context);
      const containsHandRolledMaxWidth = (node: unknown): boolean => {
        if (!node || !sourceCode) return false;
        const text = sourceCode.getText(node);
        if (/\bresolveWidthContainerClass\b/.test(text)) return false;
        return /\bmax-w-(?!full\b|none\b|\[(?:calc|min|var)\()/.test(text);
      };

      const reportedNodes = new Set<unknown>();
      const reportOnce = (node: unknown) => {
        if (reportedNodes.has(node)) return;
        reportedNodes.add(node);
        context.report({ node, messageId: "noHandRolledCanvasWidth" });
      };

      return {
        BinaryExpression(node: AstNodeLike) {
          if (node.operator !== "===" && node.operator !== "!==") return;
          const leftIsCanvas = isCanvasWidthExpr(node.left as AstNodeLike | undefined);
          const rightIsCanvas = isCanvasWidthExpr(node.right as AstNodeLike | undefined);
          if (!leftIsCanvas && !rightIsCanvas) return;

          const literal = (leftIsCanvas ? node.right : node.left) as AstNodeLike | undefined;
          if (
            literal?.type !== "Literal" ||
            (literal.value !== "centered" && literal.value !== "fluid")
          ) {
            return;
          }

          let scopeNode = node.parent ?? null;
          let bestReportNode: AstNodeLike | null = null;
          while (scopeNode) {
            if (
              scopeNode.type === "LogicalExpression" ||
              scopeNode.type === "ConditionalExpression" ||
              scopeNode.type === "CallExpression" ||
              scopeNode.type === "TemplateLiteral"
            ) {
              if (containsHandRolledMaxWidth(scopeNode)) {
                bestReportNode = scopeNode;
              }
            } else if (scopeNode.type === "JSXAttribute") {
              const nameNode = scopeNode.name as AstNodeLike | undefined;
              if (
                nameNode?.type === "JSXIdentifier" &&
                nameNode.name === "className" &&
                containsHandRolledMaxWidth(scopeNode.value)
              ) {
                bestReportNode = scopeNode;
              }
              break;
            } else if (
              scopeNode.type === "VariableDeclarator" ||
              scopeNode.type === "ReturnStatement" ||
              scopeNode.type === "BlockStatement"
            ) {
              break;
            }
            scopeNode = scopeNode.parent ?? null;
          }

          if (bestReportNode) {
            reportOnce(bestReportNode);
          }
        },
        JSXOpeningElement(node: AstNodeLike) {
          const nameNode = node.name as AstNodeLike | undefined;
          if (nameNode?.type !== "JSXIdentifier" || nameNode.name !== "MasterListPane") {
            return;
          }
          let curr = node.parent?.parent ?? null;
          while (curr) {
            if (curr.type === "JSXElement" && curr.openingElement) {
              const attr = getJsxAttr(curr.openingElement as AstNodeLike, "className");
              if (attr && sourceCode) {
                const attrText = sourceCode.getText(attr.value);
                if (/\bresolveWidthContainerClass\b/.test(attrText)) {
                  return;
                }
                if (containsHandRolledMaxWidth(attr.value)) {
                  reportOnce(attr);
                  return;
                }
              }
            }
            curr = curr.parent ?? null;
          }
        },
      };
    },
  },

  "no-segmented-data-checked": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow legacy data-checked or manual data-pressed on SegmentedControlItem; require explicit pressed prop so data-pressed and aria-pressed stay in sync.",
      },
      schema: [],
      messages: {
        noSegmentedDataChecked:
          "Use the explicit pressed={boolean} prop on <SegmentedControlItem> instead of {{attr}} so data-pressed and aria-pressed stay synchronized.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (!normalized.endsWith(".tsx") || isTestFilePath(normalized)) {
        return {};
      }

      return {
        JSXOpeningElement(node: AstNodeLike) {
          const nameNode = node.name as AstNodeLike | undefined;
          if (nameNode?.type !== "JSXIdentifier" || nameNode.name !== "SegmentedControlItem") {
            return;
          }
          for (const attrName of ["data-checked", "data-pressed"] as const) {
            const attr = getJsxAttr(node, attrName);
            if (attr) {
              context.report({
                node: attr,
                messageId: "noSegmentedDataChecked",
                data: { attr: attrName },
              });
            }
          }
        },
      };
    },
  },

  "no-unstable-react-table-data": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Require memoized data/columns references and explicit autoResetPageIndex: false on non-paginated useReactTable calls to prevent TanStack Table v8 microtask render loops.",
      },
      schema: [],
      messages: {
        unstableProp:
          "Pass a useMemo-stabilized reference to useReactTable({ {{prop}} }) instead of an inline allocating expression; unstable references trigger TanStack Table v8 microtask render storms.",
        missingAutoResetPageIndex:
          "Pass autoResetPageIndex: false to useReactTable(...) unless getPaginationRowModel is configured, preventing TanStack Table v8 RowPagination microtask re-render loops.",
      },
    },
    create(context: EslintRuleContext) {
      return {
        CallExpression(node: AstNodeLike) {
          const callee = node.callee as AstNodeLike | undefined;
          const calleeProp = callee?.property as AstNodeLike | undefined;
          const isReactTableCall =
            (callee?.type === "Identifier" && callee.name === "useReactTable") ||
            (callee?.type === "MemberExpression" &&
              calleeProp?.type === "Identifier" &&
              calleeProp.name === "useReactTable");
          if (!isReactTableCall) return;

          const args = node.arguments as AstNodeLike[] | undefined;
          const config = args?.[0];
          if (!config || config.type !== "ObjectExpression") return;

          let hasPaginationModel = false;
          let hasExplicitAutoResetFalse = false;

          for (const prop of (config.properties as AstNodeLike[] | undefined) ?? []) {
            const keyName = getObjectPropertyName(prop);
            if (!keyName) continue;
            const valueNode = prop.value as AstNodeLike | undefined;

            if ((keyName === "data" || keyName === "columns") && isUnstableReactTableExpr(valueNode)) {
              context.report({
                node: valueNode,
                messageId: "unstableProp",
                data: { prop: keyName },
              });
            } else if (keyName === "getPaginationRowModel") {
              hasPaginationModel = true;
            } else if (
              keyName === "autoResetPageIndex" &&
              valueNode?.type === "Literal" &&
              valueNode.value === false
            ) {
              hasExplicitAutoResetFalse = true;
            }
          }

          if (!hasPaginationModel && !hasExplicitAutoResetFalse) {
            context.report({
              node: config,
              messageId: "missingAutoResetPageIndex",
            });
          }
        },
      };
    },
  },

  "no-native-form-controls": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow raw HTML <select>, non-file raw <input>, and browser-native date/time/color picker types on <input>/<Input>; require @inkade/ui Select, Input, DatePicker, and TimePicker.",
      },
      schema: [],
      messages: {
        noNativeSelect:
          "Do not render raw HTML <select>; use Select / SelectTrigger / SelectPopup / SelectItem from @inkade/ui instead.",
        noRawInput:
          "Do not render raw HTML <input> (except hidden type=\"file\"); use Input from @inkade/ui instead.",
        noNativePickerType:
          "Do not use browser-native type=\"{{pickerType}}\"; use DatePicker or TimePicker from @inkade/ui instead.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (
        !normalized.endsWith(".tsx") ||
        isTestFilePath(normalized) ||
        (!/(?:^|\/)apps\/web\/src\//.test(normalized) &&
          !/(?:^|\/)apps\/clipper\/src\/ui\//.test(normalized) &&
          !/(?:^|\/)packages\/editor\/src\//.test(normalized))
      ) {
        return {};
      }

      const isAllowedCanvasInput = INLINE_CANVAS_INPUT_ALLOWLIST.some((suffix) =>
        normalized.endsWith(suffix),
      );

      return {
        JSXOpeningElement(node: AstNodeLike) {
          const nameNode = node.name as AstNodeLike | undefined;
          if (nameNode?.type !== "JSXIdentifier" || typeof nameNode.name !== "string") return;
          const tag = nameNode.name;

          if (tag === "select") {
            context.report({ node, messageId: "noNativeSelect" });
            return;
          }

          if (tag === "input" || tag === "Input") {
            const typeVals = getStaticAttrStrings(node, "type");
            const forbiddenType = typeVals.find((val) => FORBIDDEN_PICKER_TYPES.has(val));
            if (forbiddenType) {
              context.report({
                node,
                messageId: "noNativePickerType",
                data: { pickerType: forbiddenType },
              });
              return;
            }
            const isFileOnly = typeVals.length === 1 && typeVals[0] === "file";
            if (tag === "input" && !isFileOnly && !isAllowedCanvasInput) {
              context.report({ node, messageId: "noRawInput" });
            }
          }
        },
      };
    },
  },

  "no-render-ref-write": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow writing to ref.current directly inside React component/hook render bodies; move sync assignments into useLayoutEffect/useEffect or event handlers.",
      },
      schema: [],
      messages: {
        noRenderRefWrite:
          "Do not write {{target}}.current during render; wrap latest-ref synchronization in useLayoutEffect(() => { ... }) or move it into an effect/event callback.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestFilePath(normalized)) return {};
      const isTsx = normalized.endsWith(".tsx");
      const base = normalized.split("/").pop() ?? "";
      if (!isTsx && !/^use[A-Za-z0-9_-]*\.ts$/.test(base)) return {};

      interface FnScope {
        readonly isReactRenderFn: boolean;
        readonly insideNestedFn: boolean;
        readonly refNames: Set<string>;
      }
      const scopeStack: FnScope[] = [];

      const resolveFnName = (fnNode: AstNodeLike): string | null => {
        const id = fnNode.id as AstNodeLike | undefined;
        if (id?.type === "Identifier" && typeof id.name === "string") return id.name;
        const parent = fnNode.parent;
        const parentId = parent?.id as AstNodeLike | undefined;
        if (parent?.type === "VariableDeclarator" && parentId?.type === "Identifier" && typeof parentId.name === "string") {
          return parentId.name;
        }
        if (parent?.type === "CallExpression") {
          const pCallee = parent.callee as AstNodeLike | undefined;
          const pProp = pCallee?.property as AstNodeLike | undefined;
          let cName: unknown = null;
          if (pCallee?.type === "Identifier") {
            cName = pCallee.name;
          } else if (pProp?.type === "Identifier") {
            cName = pProp.name;
          }
          if (cName === "forwardRef" || cName === "memo") {
            const grandId = parent.parent?.id as AstNodeLike | undefined;
            return grandId?.type === "Identifier" && typeof grandId.name === "string" ? grandId.name : "WrappedComponent";
          }
        }
        return null;
      };

      const enterFn = (node: AstNodeLike) => {
        const enclosing = scopeStack[scopeStack.length - 1];
        if (!enclosing || !enclosing.isReactRenderFn) {
          const fnName = resolveFnName(node);
          const isHook = Boolean(fnName && /^use[A-Z0-9]/.test(fnName));
          const isComp = Boolean(isTsx && fnName && /^[A-Z]/.test(fnName));
          scopeStack.push({ isReactRenderFn: isHook || isComp, insideNestedFn: false, refNames: new Set() });
        } else {
          scopeStack.push({ isReactRenderFn: true, insideNestedFn: true, refNames: enclosing.refNames });
        }
      };
      const exitFn = () => {
        scopeStack.pop();
      };

      return {
        FunctionDeclaration: enterFn,
        "FunctionDeclaration:exit": exitFn,
        FunctionExpression: enterFn,
        "FunctionExpression:exit": exitFn,
        ArrowFunctionExpression: enterFn,
        "ArrowFunctionExpression:exit": exitFn,
        VariableDeclarator(node: AstNodeLike) {
          const active = scopeStack[scopeStack.length - 1];
          if (!active || !active.isReactRenderFn || active.insideNestedFn) return;
          const id = node.id as AstNodeLike | undefined;
          const init = node.init as AstNodeLike | undefined;
          if (id?.type !== "Identifier" || typeof id.name !== "string" || init?.type !== "CallExpression") return;
          const callee = init.callee as AstNodeLike | undefined;
          const prop = callee?.property as AstNodeLike | undefined;
          if ((callee?.type === "Identifier" && callee.name === "useRef") || (callee?.type === "MemberExpression" && prop?.type === "Identifier" && prop.name === "useRef")) {
            active.refNames.add(id.name);
          }
        },
        AssignmentExpression(node: AstNodeLike) {
          const active = scopeStack[scopeStack.length - 1];
          if (!active || !active.isReactRenderFn || active.insideNestedFn) return;
          const left = node.left as AstNodeLike | undefined;
          const prop = left?.property as AstNodeLike | undefined;
          const obj = left?.object as AstNodeLike | undefined;
          if (
            left?.type === "MemberExpression" &&
            !left.computed &&
            prop?.type === "Identifier" &&
            prop.name === "current" &&
            obj?.type === "Identifier" &&
            typeof obj.name === "string" &&
            (active.refNames.has(obj.name) || /Ref$/.test(obj.name))
          ) {
            context.report({
              node,
              messageId: "noRenderRefWrite",
              data: { target: obj.name },
            });
          }
        },
      };
    },
  },

  "no-jsx-iife": {
    meta: {
      type: "problem",
      docs: {
        description: "Disallow inline IIFE expressions inside JSX expressions; extract a render helper or component instead.",
      },
      schema: [],
      messages: {
        noJsxIife:
          "Avoid inline IIFE calls inside JSX ({(() => ...)()}); extract a small render helper function or child component before return.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (!normalized.endsWith(".tsx") || isTestFilePath(normalized)) return {};
      return {
        JSXExpressionContainer(node: AstNodeLike) {
          if (node.parent?.type === "JSXAttribute") return;
          const expr = node.expression as AstNodeLike | undefined;
          if (expr?.type !== "CallExpression") return;
          let callee = expr.callee as AstNodeLike | undefined;
          while (callee?.type === "ParenthesizedExpression") {
            callee = callee.expression as AstNodeLike | undefined;
          }
          if (callee?.type === "ArrowFunctionExpression" || callee?.type === "FunctionExpression") {
            context.report({ node: expr, messageId: "noJsxIife" });
          }
        },
      };
    },
  },
};
