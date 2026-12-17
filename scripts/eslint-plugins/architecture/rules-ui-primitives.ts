import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import {
  getContextFilename,
  getJsxAttr,
  getStaticAttrStrings,
  isTestFilePath,
  normalizePath,
  unwrapExpr,
} from "./ast-utils.ts";
import { mobilePrimitiveRules } from "./rules-mobile-primitives.ts";

const CANONICAL_GUARD_NAMES = new Set([
  "hasActiveOverlayInDom",
  "hasActiveModalDialogInDom",
  "hasActivePopupMenuInDom",
  "isEditableEventTarget",
  "isTextEditableEventTarget",
  "isInsideOutlineEditor",
  "passesAppShortcutGuards",
  "ACTIVE_OVERLAY_SELECTOR",
  "ACTIVE_MODAL_DIALOG_SELECTOR",
  "ACTIVE_POPUP_MENU_SELECTOR",
]);

const UNIFIED_OVERLAY_GUARD_CALLEES = new Set([
  "hasActiveOverlayInDom",
  "hasActiveModalDialogInDom",
  "hasActivePopupMenuInDom",
  "passesAppShortcutGuards",
  "useAppShortcut",
]);

const OVERLAY_SELECTOR_RE =
  /(?:role\s*=\s*["'](?:dialog|alertdialog|menu|listbox)["']|aria-modal|data-popup-open|data-inkade-ui-overlay|popover-popup|floating-trigger-menu|cmdk-root)/i;

const DRAG_STATE_IDENT_RE = /\bisOver\b|(?:drag|drop)/i;

const DROPZONE_ATTR_NAMES = new Set([
  "data-dropzone",
  "data-dropzone-owned",
  "data-drag-placeholder",
  "data-dragging",
  "onDrop",
  "onDragOver",
  "onDragEnter",
]);

const DROPZONE_MARKER_RE = /(?:drop[-_]?zone|drop[-_]?overlay|drag[-_]?placeholder)/i;

const PURE_ICON_TAGS = new Set(["svg", "Spinner"]);

function isTestOrHarnessPath(normalizedPath: string): boolean {
  return isTestFilePath(normalizedPath) || /(?:^|\/)(?:test-utils|__tests__|__mocks__)\//.test(normalizedPath);
}

function getMemberPropertyName(callee: AstNodeLike | null | undefined): string {
  if (callee?.type !== "MemberExpression" || callee.computed) return "";
  const prop = callee.property as AstNodeLike | undefined;
  return prop?.type === "Identifier" && typeof prop.name === "string" ? prop.name : "";
}

function getCalleeIdentifier(callee: AstNodeLike | null | undefined): string {
  const unwrapped = unwrapExpr(callee);
  if (unwrapped?.type === "Identifier" && typeof unwrapped.name === "string") {
    return unwrapped.name;
  }
  return getMemberPropertyName(unwrapped);
}

function getFirstStaticStringArg(callNode: AstNodeLike): string {
  const args = (callNode.arguments as readonly AstNodeLike[] | undefined) ?? [];
  const first = unwrapExpr(args[0]);
  if (!first) return "";
  if (first.type === "Literal" && typeof first.value === "string") return first.value;
  if (first.type === "TemplateLiteral") {
    const exprs = (first.expressions as unknown[] | undefined) ?? [];
    if (exprs.length > 0) return "";
    const quasis = (first.quasis as readonly AstNodeLike[] | undefined) ?? [];
    return quasis.map((q) => String((q.value as { cooked?: string } | undefined)?.cooked ?? "")).join("");
  }
  return "";
}

function isDocumentObject(obj: AstNodeLike | null | undefined): boolean {
  const target = unwrapExpr(obj);
  if (!target) return false;
  if (target.type === "Identifier") return target.name === "document";
  if (target.type === "MemberExpression" && !target.computed) {
    const root = unwrapExpr(target.object as AstNodeLike | undefined);
    const prop = target.property as AstNodeLike | undefined;
    return (
      root?.type === "Identifier" &&
      (root.name === "window" || root.name === "globalThis") &&
      prop?.type === "Identifier" &&
      prop.name === "document"
    );
  }
  return false;
}

function getJsxTagName(openingOrSelf: AstNodeLike | null | undefined): string {
  if (!openingOrSelf) return "";
  const rawName = openingOrSelf.name as AstNodeLike | undefined;
  if (rawName?.type === "JSXIdentifier" && typeof rawName.name === "string") return rawName.name;
  if (rawName?.type === "JSXMemberExpression") {
    const prop = rawName.property as AstNodeLike | undefined;
    if (prop?.type === "JSXIdentifier" && typeof prop.name === "string") return prop.name;
  }
  return "";
}

function isIconTagName(name: string): boolean {
  return name.endsWith("Icon") || PURE_ICON_TAGS.has(name);
}

function isPureIconExpr(expr: AstNodeLike | null | undefined): boolean {
  const unwrapped = unwrapExpr(expr);
  if (!unwrapped) return false;
  if (unwrapped.type === "JSXElement") {
    return isIconTagName(getJsxTagName(unwrapped.openingElement as AstNodeLike | undefined));
  }
  if (unwrapped.type === "JSXSelfClosingElement") {
    return isIconTagName(getJsxTagName(unwrapped));
  }
  if (unwrapped.type === "JSXFragment") {
    const children = ((unwrapped.children as readonly AstNodeLike[] | undefined) ?? []).filter(
      isSignificantJsxChild,
    );
    return children.length > 0 && children.every(isPureIconChild);
  }
  if (unwrapped.type === "ConditionalExpression") {
    return (
      isPureIconExpr(unwrapped.consequent as AstNodeLike | undefined) &&
      isPureIconExpr(unwrapped.alternate as AstNodeLike | undefined)
    );
  }
  if (unwrapped.type === "LogicalExpression") {
    const operator = unwrapped.operator;
    const left = unwrapped.left as AstNodeLike | undefined;
    const right = unwrapped.right as AstNodeLike | undefined;
    if (operator === "&&") {
      // `cond && <Icon />` only renders the right operand; still allow nested icon conjunctions.
      return isPureIconExpr(right);
    }
    return isPureIconExpr(left) && isPureIconExpr(right);
  }
  return false;
}

function isPureIconChild(child: AstNodeLike): boolean {
  if (child.type === "JSXElement") {
    return isIconTagName(getJsxTagName(child.openingElement as AstNodeLike | undefined));
  }
  if (child.type === "JSXFragment") {
    const children = ((child.children as readonly AstNodeLike[] | undefined) ?? []).filter(
      isSignificantJsxChild,
    );
    return children.length > 0 && children.every(isPureIconChild);
  }
  if (child.type === "JSXExpressionContainer") {
    return isPureIconExpr(child.expression as AstNodeLike | undefined);
  }
  return false;
}

function isSignificantJsxChild(child: AstNodeLike): boolean {
  if (child.type === "JSXText") {
    return typeof child.value === "string" && child.value.trim().length > 0;
  }
  if (child.type === "JSXExpressionContainer") {
    const expr = child.expression as AstNodeLike | undefined;
    return expr?.type !== "JSXEmptyExpression";
  }
  return true;
}

function isRawIconButtonElement(node: AstNodeLike): boolean {
  const opening = node.openingElement as AstNodeLike | undefined;
  if (!opening || getJsxTagName(opening) !== "button") return false;
  const roles = getStaticAttrStrings(opening, "role");
  if (roles.includes("radio") || roles.includes("option")) return false;
  const children = ((node.children as readonly AstNodeLike[] | undefined) ?? []).filter(isSignificantJsxChild);
  if (children.length === 0) return false;
  return children.every(isPureIconChild);
}

function exprContainsDragIdentifier(expr: AstNodeLike | null | undefined): boolean {
  const unwrapped = unwrapExpr(expr);
  if (!unwrapped) return false;
  if (unwrapped.type === "Identifier" && typeof unwrapped.name === "string") {
    return DRAG_STATE_IDENT_RE.test(unwrapped.name);
  }
  if (unwrapped.type === "MemberExpression") {
    const prop = unwrapped.property as AstNodeLike | undefined;
    if (prop?.type === "Identifier" && typeof prop.name === "string" && DRAG_STATE_IDENT_RE.test(prop.name)) {
      return true;
    }
    return exprContainsDragIdentifier(unwrapped.object as AstNodeLike | undefined);
  }
  if (unwrapped.type === "UnaryExpression") {
    return exprContainsDragIdentifier(unwrapped.argument as AstNodeLike | undefined);
  }
  if (unwrapped.type === "LogicalExpression" || unwrapped.type === "BinaryExpression") {
    return (
      exprContainsDragIdentifier(unwrapped.left as AstNodeLike | undefined) ||
      exprContainsDragIdentifier(unwrapped.right as AstNodeLike | undefined)
    );
  }
  return false;
}

function collectUnguardedClassStrings(expr: AstNodeLike | null | undefined, out: string[]): void {
  const unwrapped = unwrapExpr(expr);
  if (!unwrapped) return;
  if (unwrapped.type === "Literal" && typeof unwrapped.value === "string") {
    out.push(unwrapped.value);
    return;
  }
  if (unwrapped.type === "TemplateLiteral" && ((unwrapped.expressions as unknown[] | undefined)?.length ?? 0) === 0) {
    const quasis = (unwrapped.quasis as readonly AstNodeLike[] | undefined) ?? [];
    out.push(quasis.map((q) => String((q.value as { cooked?: string } | undefined)?.cooked ?? "")).join(""));
    return;
  }
  if (unwrapped.type === "LogicalExpression") {
    if (exprContainsDragIdentifier(unwrapped.left as AstNodeLike | undefined)) return;
    collectUnguardedClassStrings(unwrapped.left as AstNodeLike | undefined, out);
    collectUnguardedClassStrings(unwrapped.right as AstNodeLike | undefined, out);
    return;
  }
  if (unwrapped.type === "ConditionalExpression") {
    if (exprContainsDragIdentifier(unwrapped.test as AstNodeLike | undefined)) return;
    collectUnguardedClassStrings(unwrapped.consequent as AstNodeLike | undefined, out);
    collectUnguardedClassStrings(unwrapped.alternate as AstNodeLike | undefined, out);
    return;
  }
  if (unwrapped.type === "CallExpression") {
    for (const arg of (unwrapped.arguments as readonly AstNodeLike[] | undefined) ?? []) {
      collectUnguardedClassStrings(arg, out);
    }
    return;
  }
  if (unwrapped.type === "ObjectExpression") {
    for (const prop of (unwrapped.properties as readonly AstNodeLike[] | undefined) ?? []) {
      if (prop.type !== "Property") continue;
      const key = prop.key as AstNodeLike | undefined;
      if (key?.type === "Identifier" && typeof key.name === "string") {
        out.push(key.name);
      } else if (key?.type === "Literal" && typeof key.value === "string") {
        out.push(key.value);
      } else if (key?.type === "TemplateLiteral") {
        const staticKey = isStaticTemplateLiteral(key);
        if (staticKey) out.push(staticKey);
      }
    }
  }
}

function isExplicitDropzoneElement(openingEl: AstNodeLike): boolean {
  const attrs = (openingEl.attributes as readonly AstNodeLike[] | undefined) ?? [];
  for (const attr of attrs) {
    const nameNode = attr.name as AstNodeLike | undefined;
    if (attr.type === "JSXAttribute" && nameNode?.type === "JSXIdentifier" && typeof nameNode.name === "string") {
      if (DROPZONE_ATTR_NAMES.has(nameNode.name)) return true;
    }
  }
  return (
    getStaticAttrStrings(openingEl, "data-testid").some((v) => DROPZONE_MARKER_RE.test(v)) ||
    getStaticAttrStrings(openingEl, "data-slot").some((v) => DROPZONE_MARKER_RE.test(v))
  );
}

function isDashedNonDropzoneContainer(openingEl: AstNodeLike): boolean {
  if (isExplicitDropzoneElement(openingEl)) return false;
  const tagName = getJsxTagName(openingEl);
  if (tagName === "Badge" || tagName === "Button" || tagName === "TagPill" || tagName === "hr") {
    return false;
  }
  const classAttr = getJsxAttr(openingEl, "className");
  if (!classAttr) return false;
  const values: string[] = [];
  const valNode = classAttr.value as AstNodeLike | undefined;
  if (valNode?.type === "Literal" && typeof valNode.value === "string") {
    values.push(valNode.value);
  } else if (valNode?.type === "JSXExpressionContainer") {
    collectUnguardedClassStrings(valNode.expression as AstNodeLike | undefined, values);
  }
  const dashedClasses = values.filter((v) => /(?:^|\s)border-dashed(?:\s|$)/.test(v));
  if (dashedClasses.length === 0) return false;
  if (
    tagName === "span" &&
    !dashedClasses.some((v) =>
      /(?:^|\s)(?:p-\d|px-\d|py-\d|rounded-lg|rounded-xl)/.test(v),
    )
  ) {
    return false;
  }
  const tokens = values.flatMap((v) => v.split(/\s+/).filter(Boolean));
  const hasSingleEdgeBorder = tokens.some((token) =>
    /^border-[tblrxy](?:-(?:\d+|\[[^\]]+\]))?$/.test(token),
  );
  const hasContainerFrameStyle = tokens.some(
    (token) =>
      /^border(?:-(?:\d+|\[[^\]]+\]))?$/.test(token) ||
      /^rounded(?:-|$)/.test(token) ||
      /^p(?:[xytrbl])?-(?:\d|\[)/.test(token),
  );
  // A bare single-edge dashed stroke (e.g. `border-t border-dashed`) is a divider, not an empty state.
  if (hasSingleEdgeBorder && !hasContainerFrameStyle) return false;
  return true;
}

function isKeydownFunctionNode(fnNode: AstNodeLike): boolean {
  const id = fnNode.id as AstNodeLike | undefined;
  if (id?.type === "Identifier" && typeof id.name === "string" && /keydown/i.test(id.name)) {
    return true;
  }
  const parent = fnNode.parent;
  const parentId = parent?.id as AstNodeLike | undefined;
  if (
    parent?.type === "VariableDeclarator" &&
    parentId?.type === "Identifier" &&
    typeof parentId.name === "string" &&
    /keydown/i.test(parentId.name)
  ) {
    return true;
  }
  if (
    parent?.type === "CallExpression" &&
    (getCalleeIdentifier(parent.callee as AstNodeLike | undefined) === "addEventListener" ||
      getCalleeIdentifier(parent.callee as AstNodeLike | undefined) === "useEventListener")
  ) {
    return getFirstStaticStringArg(parent) === "keydown";
  }
  if (
    parent?.type === "JSXExpressionContainer" &&
    parent.parent?.type === "JSXAttribute" &&
    (parent.parent.name as AstNodeLike | undefined)?.type === "JSXIdentifier" &&
    ((parent.parent.name as AstNodeLike | undefined)?.name === "onKeyDown" ||
      (parent.parent.name as AstNodeLike | undefined)?.name === "onKeyDownCapture")
  ) {
    return true;
  }
  if (
    (parent?.type === "Property" || parent?.type === "MethodDefinition") &&
    (parent.parent?.type === "ObjectExpression" || parent.parent?.type === "ClassBody" || parent.method === true)
  ) {
    const keyName = resolveStaticKeyExpr(
      parent.key as AstNodeLike | undefined,
      Boolean(parent.computed),
    );
    if (keyName === "onKeyDown" || keyName === "onKeyDownCapture") return true;
  }
  return false;
}

function isDescendantAstNode(node: AstNodeLike, ancestor: AstNodeLike): boolean {
  let current: AstNodeLike | null | undefined = node.parent;
  while (current) {
    if (current === ancestor) return true;
    current = current.parent;
  }
  return false;
}

function isEarlyExitConsequent(node: AstNodeLike | null | undefined): boolean {
  if (!node) return false;
  if (node.type === "ReturnStatement" || node.type === "ThrowStatement") return true;
  if (node.type === "BlockStatement") {
    const body = (node.body as readonly AstNodeLike[] | undefined) ?? [];
    return body.some(
      (statement) =>
        statement.type === "ReturnStatement" || statement.type === "ThrowStatement",
    );
  }
  return false;
}

function isStaticTemplateLiteral(node: AstNodeLike): string {
  if (node.type !== "TemplateLiteral") return "";
  const exprs = (node.expressions as unknown[] | undefined) ?? [];
  if (exprs.length > 0) return "";
  const quasis = (node.quasis as readonly AstNodeLike[] | undefined) ?? [];
  return quasis
    .map((q) => String((q.value as { cooked?: string } | undefined)?.cooked ?? ""))
    .join("");
}

function resolveStaticKeyExpr(expr: AstNodeLike | null | undefined, computed: boolean): string {
  const target = unwrapExpr(expr);
  if (!target) return "";
  if (!computed) {
    if (target.type === "Identifier" && typeof target.name === "string") return target.name;
    if (target.type === "Literal" && typeof target.value === "string") return target.value;
    return "";
  }
  if (target.type === "Literal" && typeof target.value === "string") return target.value;
  return isStaticTemplateLiteral(target);
}

function getStaticMemberKeyName(node: AstNodeLike | null | undefined): string {
  if (node?.type !== "MemberExpression") return "";
  return resolveStaticKeyExpr(node.property as AstNodeLike | undefined, Boolean(node.computed));
}

function unwrapPatternTarget(node: AstNodeLike | null | undefined): AstNodeLike | null | undefined {
  return node?.type === "AssignmentPattern" ? (node.left as AstNodeLike | undefined) : node;
}

const RAW_MOBILE_PALETTE_KEYS = new Set([
  "background",
  "card",
  "border",
  "input",
  "primary",
  "ground",
  "onPrimary",
]);

function inspectObjectPatternColors(args: {
  readonly pattern: AstNodeLike | null | undefined;
  readonly fromColorsObject: boolean;
  readonly allowColorsAlias?: boolean | undefined;
  readonly scope: Map<string, boolean>;
  readonly context: EslintRuleContext;
}): void {
  const { pattern, fromColorsObject, allowColorsAlias = true, scope, context } = args;
  const target = unwrapPatternTarget(pattern);
  if (target?.type !== "ObjectPattern") return;

  for (const prop of (target.properties as readonly AstNodeLike[] | undefined) ?? []) {
    if (prop.type !== "Property") continue;
    const keyName = resolveStaticKeyExpr(
      prop.key as AstNodeLike | undefined,
      Boolean(prop.computed),
    );
    const valueNode = unwrapPatternTarget(prop.value as AstNodeLike | undefined);
    if (fromColorsObject) {
      if (RAW_MOBILE_PALETTE_KEYS.has(keyName)) {
        context.report({
          node: prop,
          messageId: "rawMobilePaletteToken",
          data: { prop: keyName },
        });
      }
      continue;
    }
    if (keyName === "colors") {
      if (!allowColorsAlias) {
        recordPatternNonColorShadow(valueNode, scope);
        continue;
      }
      if (valueNode?.type === "Identifier" && typeof valueNode.name === "string") {
        scope.set(valueNode.name, true);
      } else if (valueNode?.type === "ObjectPattern") {
        inspectObjectPatternColors({
          pattern: valueNode,
          fromColorsObject: true,
          scope,
          context,
        });
      }
    } else if (valueNode?.type === "ObjectPattern") {
      inspectObjectPatternColors({
        pattern: valueNode,
        fromColorsObject: false,
        allowColorsAlias,
        scope,
        context,
      });
    }
  }
}

function recordPatternNonColorShadow(
  pattern: AstNodeLike | null | undefined,
  scope: Map<string, boolean>,
): void {
  const target = unwrapPatternTarget(pattern);
  if (!target) return;
  if (target.type === "Identifier" && typeof target.name === "string") {
    scope.set(target.name, false);
    return;
  }
  if (target.type !== "ObjectPattern") return;
  for (const prop of (target.properties as readonly AstNodeLike[] | undefined) ?? []) {
    if (prop.type === "Property") {
      recordPatternNonColorShadow(prop.value as AstNodeLike | undefined, scope);
    }
  }
}

export const uiPrimitiveRules: Record<string, EslintRuleModule> = {
  "no-raw-toast-manager": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow bypassing inkadeNotifier by importing or calling toastManager directly outside @inkade/ui notifier internals.",
      },
      schema: [],
      messages: {
        rawToastManager:
          "Do not call or import raw toastManager directly; use inkadeNotifier (success/error/warning/info/withUndo) from @inkade/ui or features/shell/notifier.ts instead.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestOrHarnessPath(normalized)) return {};
      // The clipper toast bridge is the sanctioned Control UI ToastProvider adapter (same role as
      // @inkade/ui notifier internals); all other clipper files must go through inkadeNotifier.
      if (/(?:^|\/)apps\/clipper\/src\/ui\/shared\/useClipperToastBridge\.ts$/.test(normalized)) {
        return {};
      }
      if (
        !/(?:^|\/)(?:apps\/(?:web|desktop|mobile|clipper)|packages\/(?!ui\/))/.test(normalized)
      ) {
        return {};
      }
      const DIRECT_METHODS = new Set(["add", "update", "promise", "close"]);
      const isToastManagerRef = (expr: AstNodeLike | null | undefined): boolean => {
        const target = unwrapExpr(expr);
        if (!target) return false;
        if (target.type === "Identifier" && target.name === "toastManager") return true;
        if (target.type === "MemberExpression" && getStaticMemberKeyName(target) === "toastManager") {
          const root = unwrapExpr(target.object as AstNodeLike | undefined);
          return root?.type === "Identifier" && root.name === "ui";
        }
        return false;
      };
      const reportDestructuredMethods = (pattern: AstNodeLike | null | undefined): void => {
        if (pattern?.type !== "ObjectPattern") return;
        for (const prop of (pattern.properties as readonly AstNodeLike[] | undefined) ?? []) {
          if (prop.type !== "Property") continue;
          const keyName = resolveStaticKeyExpr(
            prop.key as AstNodeLike | undefined,
            Boolean(prop.computed),
          );
          if (DIRECT_METHODS.has(keyName)) {
            context.report({ node: prop, messageId: "rawToastManager" });
          }
        }
      };
      return {
        ImportDeclaration(node: AstNodeLike) {
          if (node.importKind === "type") return;
          for (const spec of (node.specifiers as readonly AstNodeLike[] | undefined) ?? []) {
            const imported = spec.imported as AstNodeLike | undefined;
            if (spec.type === "ImportSpecifier" && spec.importKind !== "type" && imported?.name === "toastManager") {
              context.report({ node: spec, messageId: "rawToastManager" });
            }
          }
        },
        VariableDeclarator(node: AstNodeLike) {
          if (!isToastManagerRef(node.init as AstNodeLike | undefined)) return;
          reportDestructuredMethods(node.id as AstNodeLike | undefined);
        },
        CallExpression(node: AstNodeLike) {
          const callee = unwrapExpr(node.callee as AstNodeLike | undefined);
          if (callee?.type !== "MemberExpression") return;
          const propName = getStaticMemberKeyName(callee);
          if (!DIRECT_METHODS.has(propName)) return;
          if (isToastManagerRef(callee.object as AstNodeLike | undefined)) {
            context.report({ node, messageId: "rawToastManager" });
          }
        },
      };
    },
  },

  "no-raw-icon-button-or-dashed-empty": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow raw icon-only <button> elements and handwritten border-dashed non-dropzone empty containers in web business source.",
      },
      schema: [],
      messages: {
        rawIconButton:
          'Raw icon-only <button> detected in business layer; use <Button size="icon-xs|icon-sm" variant="ghost|outline"> or <ToolbarButton> from @inkade/ui instead.',
        dashedEmptyContainer:
          'Handwritten "border-dashed" non-dropzone container detected; use <Empty surface="dashed"> or <EmptyState surface="dashed"> from @inkade/ui (or mark genuine dropzones with data-dropzone="true").',
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (!normalized.endsWith(".tsx") || isTestOrHarnessPath(normalized)) return {};
      if (!/(?:^|\/)apps\/web\/src\//.test(normalized)) return {};
      return {
        JSXElement(node: AstNodeLike) {
          if (isRawIconButtonElement(node)) {
            context.report({ node: node.openingElement ?? node, messageId: "rawIconButton" });
          }
        },
        JSXOpeningElement(node: AstNodeLike) {
          if (isDashedNonDropzoneContainer(node)) {
            context.report({ node, messageId: "dashedEmptyContainer" });
          }
        },
      };
    },
  },

  "no-adhoc-keydown-overlay-guard": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow ad-hoc DOM overlay queries or redeclared shortcut/overlay guard helpers outside shared shortcuts.ts.",
      },
      schema: [],
      messages: {
        redeclaredOverlayGuard:
          'Do not redeclare shortcut/overlay guard "{{name}}"; import it from lib/shortcuts.ts / @inkade/ui instead.',
        adhocOverlayQuery:
          "Do not query DOM overlay selectors directly in business code; consume hasActiveOverlayInDom / hasActiveModalDialogInDom / passesAppShortcutGuards from lib/shortcuts.ts.",
        adhocKeydownOverlayCheck:
          "Ad-hoc overlay selector check inside keydown handler; use hasActiveOverlayInDom / passesAppShortcutGuards / useAppShortcut from lib/shortcuts.ts.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestOrHarnessPath(normalized) || !/(?:^|\/)apps\/web\/src\/.*\.(?:ts|tsx)$/.test(normalized)) {
        return {};
      }
      if (normalized.endsWith("/apps/web/src/lib/shortcuts.ts")) return {};
      interface KeydownFrame {
        readonly fnNode: AstNodeLike;
        readonly isKeydown: boolean;
        readonly guardCalls: AstNodeLike[];
        readonly closestChecks: AstNodeLike[];
      }
      const keydownFrames: KeydownFrame[] = [];
      const enterFn = (node: AstNodeLike): void => {
        keydownFrames.push({
          fnNode: node,
          isKeydown: isKeydownFunctionNode(node),
          guardCalls: [],
          closestChecks: [],
        });
      };
      const isGuardedClosestCheck = (check: AstNodeLike, frame: KeydownFrame): boolean => {
        const containsGuard = (node: AstNodeLike): boolean =>
          frame.guardCalls.some(
            (guardCall) => guardCall === node || isDescendantAstNode(guardCall, node),
          );
        let statement: AstNodeLike | null = null;
        let current: AstNodeLike | null | undefined = check.parent;
        while (current && current !== frame.fnNode) {
          const type = String(current.type ?? "");
          if (type.endsWith("Statement") || type === "VariableDeclaration") {
            statement = current;
            break;
          }
          current = current.parent;
        }
        if (!statement) return false;
        // Same condition/statement (e.g. `hasActiveOverlayInDom() || target.closest(...)`).
        if (containsGuard(statement)) return true;
        // Or a preceding early-return guard clause in the same block dominates the check.
        const container = statement.parent;
        if (container?.type === "BlockStatement" || container?.type === "Program") {
          const body = (container.body as readonly AstNodeLike[] | undefined) ?? [];
          const index = body.indexOf(statement);
          for (let i = 0; i < index; i += 1) {
            const previous = body[i];
            if (
              previous?.type === "IfStatement" &&
              containsGuard(previous.test as AstNodeLike) &&
              isEarlyExitConsequent(previous.consequent as AstNodeLike | undefined)
            ) {
              return true;
            }
          }
        }
        return false;
      };
      const exitFn = (): void => {
        const frame = keydownFrames.pop();
        if (!frame || !frame.isKeydown) return;
        for (const callNode of frame.closestChecks) {
          if (isGuardedClosestCheck(callNode, frame)) continue;
          context.report({ node: callNode, messageId: "adhocKeydownOverlayCheck" });
        }
      };
      const checkIdentifierDecl = (node: AstNodeLike, idNode: AstNodeLike | undefined): void => {
        if (idNode?.type === "Identifier" && typeof idNode.name === "string" && CANONICAL_GUARD_NAMES.has(idNode.name)) {
          context.report({ node, messageId: "redeclaredOverlayGuard", data: { name: idNode.name } });
        }
      };
      return {
        FunctionDeclaration(node: AstNodeLike) {
          checkIdentifierDecl(node, node.id as AstNodeLike | undefined);
          enterFn(node);
        },
        "FunctionDeclaration:exit": exitFn,
        FunctionExpression: enterFn,
        "FunctionExpression:exit": exitFn,
        ArrowFunctionExpression: enterFn,
        "ArrowFunctionExpression:exit": exitFn,
        VariableDeclarator(node: AstNodeLike) {
          checkIdentifierDecl(node, node.id as AstNodeLike | undefined);
        },
        CallExpression(node: AstNodeLike) {
          const calleeName = getCalleeIdentifier(node.callee as AstNodeLike | undefined);
          const frame = keydownFrames[keydownFrames.length - 1];
          if (frame && UNIFIED_OVERLAY_GUARD_CALLEES.has(calleeName)) {
            frame.guardCalls.push(node);
          }
          const callee = unwrapExpr(node.callee as AstNodeLike | undefined);
          if (callee?.type !== "MemberExpression" || callee.computed) return;
          const propName = getMemberPropertyName(callee);
          const selectorArg = getFirstStaticStringArg(node);
          if (!selectorArg || !OVERLAY_SELECTOR_RE.test(selectorArg)) return;
          if ((propName === "querySelector" || propName === "querySelectorAll") && isDocumentObject(callee.object as AstNodeLike | undefined)) {
            context.report({ node, messageId: "adhocOverlayQuery" });
          } else if (frame && (propName === "closest" || propName === "matches")) {
            frame.closestChecks.push(node);
          }
        },
      };
    },
  },

  "no-raw-mobile-palette-tokens": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow reading raw compatibility palette keys (colors.background/card/border/input/primary/ground/onPrimary) inside apps/mobile/{src/{features,components,editor},app}/**; require MobileBorderlessTokens semantic keys.",
      },
      schema: [],
      messages: {
        rawMobilePaletteToken:
          "Do not read raw compatibility token 'colors.{{prop}}' inside Mobile UI/app files; use MobileBorderlessTokens (canvas, subtleSurface, elevatedSurface, surfaceRim, hairline, actionTint, actionTintOnSolid, actionTintSubtle) instead.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      const inMobileUiScope =
        /(?:^|\/)apps\/mobile\/(?:src\/(?:features|components|lib|shell|capture|editor)|app)\/.*\.(?:ts|tsx)$/.test(
          normalized,
        );
      const allowlisted =
        isTestOrHarnessPath(normalized) ||
        /(?:^|\/)apps\/mobile\/src\/components\/native\/native-row-chip-helpers\.ts$/.test(
          normalized,
        );
      if (!inMobileUiScope || allowlisted) {
        return {};
      }

      const scopeStack: Array<Map<string, boolean>> = [new Map<string, boolean>()];
      const themeAliasStack: Array<Map<string, boolean>> = [new Map<string, boolean>()];
      const activeScope = (): Map<string, boolean> => {
        const scope = scopeStack[scopeStack.length - 1];
        if (!scope) throw new Error("scope stack must not be empty");
        return scope;
      };
      const activeThemeScope = (): Map<string, boolean> => {
        const scope = themeAliasStack[themeAliasStack.length - 1];
        if (!scope) throw new Error("theme scope stack must not be empty");
        return scope;
      };
      const isUseMobileThemeCall = (expr: AstNodeLike | null | undefined): boolean => {
        const target = unwrapExpr(expr);
        if (target?.type !== "CallExpression") return false;
        const callee = unwrapExpr(target.callee as AstNodeLike | undefined);
        return callee?.type === "Identifier" && callee.name === "useMobileTheme";
      };
      const isThemeIdentifier = (name: string): boolean => {
        if (name === "theme") return true;
        for (let i = themeAliasStack.length - 1; i >= 0; i -= 1) {
          const scope = themeAliasStack[i];
          if (scope?.has(name)) return Boolean(scope.get(name));
        }
        return false;
      };
      const isThemeSourceExpr = (expr: AstNodeLike | null | undefined): boolean => {
        const target = unwrapExpr(expr);
        if (!target) return false;
        if (target.type === "Identifier" && typeof target.name === "string") {
          return isThemeIdentifier(target.name);
        }
        if (target.type === "MemberExpression" && getStaticMemberKeyName(target) === "theme") {
          return isUseMobileThemeCall(target.object as AstNodeLike | undefined);
        }
        return false;
      };
      const isAliasedColorsId = (name: string): boolean => {
        for (let i = scopeStack.length - 1; i >= 0; i -= 1) {
          const scope = scopeStack[i];
          if (scope?.has(name)) return Boolean(scope.get(name));
        }
        return false;
      };
      const inspectUseMobileThemePattern = (
        pattern: AstNodeLike,
        colorsScope: Map<string, boolean>,
        themeScope: Map<string, boolean>,
      ): void => {
        if (pattern.type !== "ObjectPattern") return;
        for (const prop of (pattern.properties as readonly AstNodeLike[] | undefined) ?? []) {
          if (prop.type !== "Property") continue;
          const keyName = resolveStaticKeyExpr(
            prop.key as AstNodeLike | undefined,
            Boolean(prop.computed),
          );
          const valueNode = unwrapPatternTarget(prop.value as AstNodeLike | undefined);
          if (keyName === "theme") {
            if (valueNode?.type === "Identifier" && typeof valueNode.name === "string") {
              themeScope.set(valueNode.name, true);
            } else if (valueNode?.type === "ObjectPattern") {
              recordPatternNonColorShadow(valueNode, colorsScope);
              inspectObjectPatternColors({
                pattern: valueNode,
                fromColorsObject: false,
                allowColorsAlias: true,
                scope: colorsScope,
                context,
              });
            } else if (valueNode) {
              recordPatternNonColorShadow(valueNode, colorsScope);
            }
            continue;
          }
          if (keyName === "colors") {
            if (valueNode?.type === "Identifier" && typeof valueNode.name === "string") {
              colorsScope.set(valueNode.name, true);
            } else if (valueNode?.type === "ObjectPattern") {
              inspectObjectPatternColors({
                pattern: valueNode,
                fromColorsObject: true,
                scope: colorsScope,
                context,
              });
            } else if (valueNode) {
              recordPatternNonColorShadow(valueNode, colorsScope);
            }
            continue;
          }
          if (valueNode?.type === "Identifier" && typeof valueNode.name === "string") {
            themeScope.set(valueNode.name, false);
          }
          recordPatternNonColorShadow(valueNode, colorsScope);
        }
      };
      const pushScope = (fnNode: AstNodeLike): void => {
        const next = new Map<string, boolean>();
        const nextTheme = new Map<string, boolean>();
        scopeStack.push(next);
        themeAliasStack.push(nextTheme);
        for (const param of (fnNode.params as readonly AstNodeLike[] | undefined) ?? []) {
          const paramTarget = unwrapPatternTarget(param);
          if (paramTarget?.type === "Identifier" && typeof paramTarget.name === "string") {
            nextTheme.set(paramTarget.name, false);
            if (paramTarget.name === "colors") next.set(paramTarget.name, true);
            continue;
          }
          if (paramTarget?.type === "ObjectPattern") {
            for (const prop of (paramTarget.properties as readonly AstNodeLike[] | undefined) ?? []) {
              if (prop.type !== "Property") continue;
              const keyName = resolveStaticKeyExpr(
                prop.key as AstNodeLike | undefined,
                Boolean(prop.computed),
              );
              const valueNode = unwrapPatternTarget(prop.value as AstNodeLike | undefined);
              if (keyName === "theme" && valueNode?.type === "Identifier" && typeof valueNode.name === "string") {
                nextTheme.set(valueNode.name, true);
              }
            }
            inspectObjectPatternColors({
              pattern: paramTarget,
              fromColorsObject: false,
              allowColorsAlias: true,
              scope: next,
              context,
            });
          }
        }
      };
      const popScope = (): void => {
        if (scopeStack.length > 1) scopeStack.pop();
        if (themeAliasStack.length > 1) themeAliasStack.pop();
      };

      return {
        FunctionDeclaration: pushScope,
        "FunctionDeclaration:exit": popScope,
        FunctionExpression: pushScope,
        "FunctionExpression:exit": popScope,
        ArrowFunctionExpression: pushScope,
        "ArrowFunctionExpression:exit": popScope,
        VariableDeclarator(node: AstNodeLike) {
          const scope = activeScope();
          const themeScope = activeThemeScope();
          const id = node.id as AstNodeLike | undefined;
          const init = unwrapExpr(node.init as AstNodeLike | undefined);
          if (isUseMobileThemeCall(init)) {
            if (id?.type === "ObjectPattern") {
              recordPatternNonColorShadow(id, scope);
              inspectUseMobileThemePattern(id, scope, themeScope);
            } else {
              recordPatternNonColorShadow(id, scope);
              if (id?.type === "Identifier" && typeof id.name === "string") {
                themeScope.set(id.name, false);
              }
            }
            return;
          }
          const initIsColors =
            init?.type === "MemberExpression" &&
            getStaticMemberKeyName(init) === "colors" &&
            isThemeSourceExpr(init.object as AstNodeLike | undefined);
          if (initIsColors) {
            if (id?.type === "Identifier" && typeof id.name === "string") {
              scope.set(id.name, true);
              themeScope.set(id.name, false);
              return;
            }
            recordPatternNonColorShadow(id, scope);
            inspectObjectPatternColors({
              pattern: id,
              fromColorsObject: true,
              scope,
              context,
            });
            return;
          }
          if (id?.type === "ObjectPattern") {
            const initIsThemeSource = isThemeSourceExpr(init);
            recordPatternNonColorShadow(id, scope);
            inspectObjectPatternColors({
              pattern: id,
              fromColorsObject: false,
              allowColorsAlias: initIsThemeSource,
              scope,
              context,
            });
            return;
          }
          recordPatternNonColorShadow(id, scope);
          if (id?.type === "Identifier" && typeof id.name === "string") {
            themeScope.set(id.name, false);
          }
        },
        MemberExpression(node: AstNodeLike) {
          const propName = getStaticMemberKeyName(node);
          if (!propName || !RAW_MOBILE_PALETTE_KEYS.has(propName)) return;
          const obj = unwrapExpr(node.object as AstNodeLike | undefined);
          if (!obj) return;
          const hitsThemeColors =
            obj.type === "MemberExpression" &&
            getStaticMemberKeyName(obj) === "colors" &&
            isThemeSourceExpr(obj.object as AstNodeLike | undefined);
          const hitsAliasedColors =
            obj.type === "Identifier" &&
            typeof obj.name === "string" &&
            isAliasedColorsId(obj.name);
          if (!hitsThemeColors && !hitsAliasedColors) return;
          context.report({
            node,
            messageId: "rawMobilePaletteToken",
            data: { prop: propName },
          });
        },
      };
    },
  },
  ...mobilePrimitiveRules,
};
