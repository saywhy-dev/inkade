export interface EslintReportDescriptor {
  readonly node: unknown;
  readonly messageId: string;
  readonly data?: Record<string, string>;
}

export interface EslintRuleContext {
  readonly filename?: string;
  getFilename?(): string;
  report(descriptor: EslintReportDescriptor): void;
}

export interface AstNodeLike {
  readonly type: string;
  readonly parent?: AstNodeLike | null;
  readonly [key: string]: unknown;
}

const USER_FACING_JSX_ATTRS = new Set([
  "placeholder",
  "title",
  "aria-label",
  "alt",
  "label",
  "description",
  "oldLabel",
  "newLabel",
  "rootTitle",
  "emptyText",
  "accessibilityLabel",
  "accessibilityHint",
  "holdingLabel",
]);

const TOAST_CALLEES = new Set([
  "showSuccessToast",
  "showErrorToast",
  "showUndoToast",
]);

const TOAST_MEMBER_METHODS = new Set([
  "success",
  "error",
  "info",
  "warning",
  "message",
  "loading",
]);

const NOTIFIER_TEXT_KEYS = new Set([
  "title",
  "description",
  "message",
  "undoLabel",
  "undoErrorTitle",
  "actionLabel",
]);

const EXCLUDED_JSX_TEXT_PARENTS = new Set([
  "Trans",
  "Kbd",
  "kbd",
  "code",
  "pre",
  "script",
  "style",
]);

const ALLOWED_TECHNICAL_TOKENS = new Set([
  "Inkade",
  "BB",
  "Paseo",
  "Cindy",
  "MCP",
  "/mcp",
  "/dispatch",
  ".md",
  "⌘K",
  "⌘.",
  "G D",
  "G I",
  "G L",
  "G T",
  "E",
  "Esc",
  "https://...",
  "bb://thread/...",
  "ink_...",
  "you@example.com",
  "••••••••",
  "mermaid",
]);

/** Locale identifiers whose comparison selects copy instead of routing through @inkade/i18n. */
const LOCALE_IDENTIFIERS = new Set([
  "locale",
  "lang",
  "language",
  "currentLocale",
  "resolvedLocale",
  "activeLocale",
  "preferredLocale",
]);

/** Locale tags are routing values, not user-facing copy. */
const LANGUAGE_TAGS = new Set(["zh", "en", "zh-cn", "en-us", "zh-tw", "ja", "ja-jp"]);

/**
 * Bilingual copy bypasses (OPT-01). There are no exceptions any more: the Liquid template token
 * catalog under `packages/editor/src/template/` migrated to `@inkade/i18n`, so any locale-forked
 * branch or `labelZh/labelEn/descZh/descEn` field anywhere in `packages/*` or `apps/*` fails lint.
 */
const BILINGUAL_FIELD_ALLOWED_PATHS: readonly string[] = [];
const BILINGUAL_FIELD_RE =
  /^(?:label|desc|description|title|text|message|name|help|hint|placeholder|summary|tooltip)(?:Zh|En|Cn|Tw|Ja)$/;

/** Object/TS property key name for a static (non-computed) key node. */
function staticPropertyKeyName(key: AstNodeLike | undefined): string | null {
  if (key?.type === "Identifier" && typeof key.name === "string") return key.name;
  if (key?.type === "Literal" && typeof key.value === "string") return key.value;
  return null;
}

function isBilingualFieldAllowed(normalizedPath: string): boolean {
  return BILINGUAL_FIELD_ALLOWED_PATHS.some((allowed) => normalizedPath.includes(allowed));
}

function isLocaleIdentifierExpr(node: AstNodeLike | null | undefined): boolean {
  if (!node) return false;
  if (node.type === "Identifier" && typeof node.name === "string") {
    return LOCALE_IDENTIFIERS.has(node.name);
  }
  if (node.type === "MemberExpression") {
    const prop = node.property as AstNodeLike | undefined;
    if (
      !node.computed &&
      prop?.type === "Identifier" &&
      typeof prop.name === "string" &&
      LOCALE_IDENTIFIERS.has(prop.name)
    ) {
      return true;
    }
    const obj = node.object as AstNodeLike | undefined;
    if (
      prop?.type === "Identifier" &&
      prop.name === "language" &&
      obj?.type === "Identifier" &&
      obj.name === "i18n"
    ) {
      return true;
    }
  }
  return false;
}

function isLanguageTagLiteral(node: AstNodeLike | null | undefined): boolean {
  return (
    node?.type === "Literal" &&
    typeof node.value === "string" &&
    LANGUAGE_TAGS.has(node.value.trim().toLowerCase())
  );
}

/** True when a comparison tests a locale identifier against a zh/en style language tag. */
function isLocaleLanguageComparison(node: AstNodeLike | null | undefined): boolean {
  if (!node || node.type !== "BinaryExpression") return false;
  const operator = node.operator;
  if (operator !== "===" && operator !== "!==" && operator !== "==" && operator !== "!=") {
    return false;
  }
  const left = node.left as AstNodeLike | undefined;
  const right = node.right as AstNodeLike | undefined;
  return (
    (isLocaleIdentifierExpr(left) && isLanguageTagLiteral(right)) ||
    (isLocaleIdentifierExpr(right) && isLanguageTagLiteral(left))
  );
}

function isMeaningfulHumanText(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (ALLOWED_TECHNICAL_TOKENS.has(trimmed)) return false;
  // Pure punctuation, numbers, emojis, or single-symbol tokens are allowed.
  if (!/[\p{L}\u4e00-\u9fff]/u.test(trimmed)) return false;
  // Allow purely technical single-letter or route/URL prefixes.
  if (/^[a-z]$/i.test(trimmed)) return false;
  if (/^(https?:\/\/|\/[a-z0-9/_-]+)$/i.test(trimmed)) return false;
  return true;
}

function isIgnorableJsxText(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (!isMeaningfulHumanText(trimmed)) return true;
  // Allow pure template interpolation placeholders like `{{name}}` and keycap shortcuts like `⌘⇧K` or `Ctrl+K`.
  if (/^\{\{\s*[a-zA-Z0-9_]+\s*\}\}$/.test(trimmed)) return true;
  if (/^(?:[A-Z0-9_.-]+|⌘.+|Ctrl\+.+|Shift\+.+|Alt\+.+|v\d+.*)$/.test(trimmed)) return true;
  return false;
}

function hasExcludedJsxAncestor(node: AstNodeLike): boolean {
  let curr = node.parent ?? null;
  while (curr) {
    if (curr.type === "JSXElement") {
      const opening = curr.openingElement as AstNodeLike | undefined;
      const nameNode = opening?.name as AstNodeLike | undefined;
      if (nameNode?.type === "JSXIdentifier" && typeof nameNode.name === "string") {
        if (EXCLUDED_JSX_TEXT_PARENTS.has(nameNode.name)) {
          return true;
        }
      }
    }
    curr = curr.parent ?? null;
  }
  return false;
}

interface HardcodedStringHit {
  readonly node: AstNodeLike;
  readonly value: string;
}

function collectHardcodedStrings(expr: AstNodeLike | null | undefined, out: HardcodedStringHit[]): void {
  if (!expr) return;
  if (expr.type === "Literal" && typeof expr.value === "string") {
    if (isMeaningfulHumanText(expr.value)) {
      out.push({ node: expr, value: expr.value });
    }
    return;
  }
  if (expr.type === "TemplateLiteral") {
    const quasis = (expr.quasis as AstNodeLike[] | undefined) ?? [];
    for (const quasi of quasis) {
      const val = quasi.value as { cooked?: unknown; raw?: unknown } | undefined;
      let text = "";
      if (typeof val?.cooked === "string") {
        text = val.cooked;
      } else if (typeof val?.raw === "string") {
        text = val.raw;
      }
      if (isMeaningfulHumanText(text)) {
        out.push({ node: expr, value: text });
        return;
      }
    }
    return;
  }
  if (expr.type === "ConditionalExpression") {
    collectHardcodedStrings(expr.consequent as AstNodeLike | undefined, out);
    collectHardcodedStrings(expr.alternate as AstNodeLike | undefined, out);
    return;
  }
  if (expr.type === "LogicalExpression") {
    collectHardcodedStrings(expr.left as AstNodeLike | undefined, out);
    collectHardcodedStrings(expr.right as AstNodeLike | undefined, out);
    return;
  }
  if (
    expr.type === "TSAsExpression" ||
    expr.type === "TSSatisfiesExpression" ||
    expr.type === "TSNonNullExpression" ||
    expr.type === "ParenthesizedExpression"
  ) {
    collectHardcodedStrings(expr.expression as AstNodeLike | undefined, out);
  }
}

function reportToastHits(
  context: EslintRuleContext,
  hits: readonly HardcodedStringHit[],
): void {
  for (const item of hits) {
    context.report({
      node: item.node,
      messageId: "hardcodedToast",
      data: { value: JSON.stringify(item.value.trim().slice(0, 48)) },
    });
  }
}

function collectObjectStringHits(
  objExpr: AstNodeLike,
  allowedKeys: ReadonlySet<string>,
  out: HardcodedStringHit[],
): void {
  const props = (objExpr.properties as AstNodeLike[] | undefined) ?? [];
  for (const prop of props) {
    if (prop.type !== "Property" || prop.computed) continue;
    const keyNode = prop.key as AstNodeLike | undefined;
    let keyName: string | null = null;
    if (keyNode?.type === "Identifier" && typeof keyNode.name === "string") {
      keyName = keyNode.name;
    } else if (keyNode?.type === "Literal" && typeof keyNode.value === "string") {
      keyName = keyNode.value;
    }
    if (keyName && allowedKeys.has(keyName)) {
      collectHardcodedStrings(prop.value as AstNodeLike | undefined, out);
    }
  }
}

export const inkadeI18nPlugin = {
  meta: {
    name: "inkade-i18n",
    version: "0.2.0",
  },
  rules: {
    "no-hardcoded-ui-string": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Disallow hardcoded user-facing strings in UI JSX text, JSX attributes, JSX expressions, and toast/notifier calls; use @inkade/i18n t(...) instead.",
        },
        schema: [],
        messages: {
          hardcodedAttr:
            'Hardcoded user-facing string {{value}} in JSX attribute "{{attr}}". Use t("...") from @inkade/i18n.',
          hardcodedToast:
            'Hardcoded user-facing string {{value}} in toast/notifier call. Use t("...") from @inkade/i18n.',
          hardcodedJsxExpr:
            'Hardcoded user-facing string {{value}} inside JSX expression. Use t("...") from @inkade/i18n.',
          hardcodedJsxText:
            'Hardcoded user-facing JSX text {{value}}. Use t("...") from @inkade/i18n.',
          bilingualLocaleBranch:
            'Bilingual branch on {{locale}} returning hardcoded copy {{value}}. Route both languages through @inkade/i18n t(...) instead of forking UI copy by locale.',
          bilingualBypassField:
            'Bilingual bypass field "{{field}}" (e.g. labelZh/labelEn/descEn) duplicates user-facing copy outside @inkade/i18n. Use translation keys in zh-CN and en-US catalogs.',
        },
      },
      create(context: EslintRuleContext) {
        const normalized = (context.filename ?? context.getFilename?.() ?? "").replace(/\\/g, "/");
        const bilingualAllowlist = isBilingualFieldAllowed(normalized);

        const reportBranchStrings = (
          branch: AstNodeLike | undefined,
          reportNode: AstNodeLike,
          localeLabel: string,
        ) => {
          const found: HardcodedStringHit[] = [];
          collectHardcodedStrings(branch, found);
          for (const hit of found) {
            if (LANGUAGE_TAGS.has(hit.value.trim().toLowerCase())) continue;
            context.report({
              node: reportNode,
              messageId: "bilingualLocaleBranch",
              data: {
                locale: localeLabel,
                value: JSON.stringify(hit.value.trim().slice(0, 48)),
              },
            });
            return;
          }
        };

        return {
          ConditionalExpression(node: AstNodeLike) {
            const test = node.test as AstNodeLike | undefined;
            if (!isLocaleLanguageComparison(test)) return;
            const localeLabel = LOCALE_IDENTIFIERS.has(
              ((test?.left as AstNodeLike | undefined)?.name as string) ?? "",
            )
              ? String((test?.left as AstNodeLike | undefined)?.name)
              : "locale";
            reportBranchStrings(node.consequent as AstNodeLike | undefined, node, localeLabel);
            reportBranchStrings(node.alternate as AstNodeLike | undefined, node, localeLabel);
          },

          ...(bilingualAllowlist
            ? {}
            : {
                Property(node: AstNodeLike) {
                  const keyName = staticPropertyKeyName(node.key as AstNodeLike | undefined);
                  if (!keyName || !BILINGUAL_FIELD_RE.test(keyName)) return;
                  context.report({
                    node,
                    messageId: "bilingualBypassField",
                    data: { field: keyName },
                  });
                },
                MemberExpression(node: AstNodeLike) {
                  const prop = node.property as AstNodeLike | undefined;
                  if (prop?.type !== "Identifier" || typeof prop.name !== "string") return;
                  if (!BILINGUAL_FIELD_RE.test(prop.name)) return;
                  context.report({
                    node,
                    messageId: "bilingualBypassField",
                    data: { field: prop.name },
                  });
                },
                TSPropertySignature(node: AstNodeLike) {
                  const keyName = staticPropertyKeyName(node.key as AstNodeLike | undefined);
                  if (!keyName || !BILINGUAL_FIELD_RE.test(keyName)) return;
                  context.report({
                    node,
                    messageId: "bilingualBypassField",
                    data: { field: keyName },
                  });
                },
              }),

          JSXAttribute(node: AstNodeLike) {
            const nameNode = node.name as AstNodeLike | undefined;
            const attrName =
              nameNode?.type === "JSXIdentifier" && typeof nameNode.name === "string"
                ? nameNode.name
                : null;
            if (!attrName || !USER_FACING_JSX_ATTRS.has(attrName)) return;
            const valueNode = node.value as AstNodeLike | undefined;
            if (!valueNode) return;

            if (valueNode.type === "Literal" && typeof valueNode.value === "string") {
              if (isMeaningfulHumanText(valueNode.value)) {
                context.report({
                  node: valueNode,
                  messageId: "hardcodedAttr",
                  data: {
                    attr: attrName,
                    value: JSON.stringify(valueNode.value.trim().slice(0, 48)),
                  },
                });
              }
              return;
            }

            if (valueNode.type === "JSXExpressionContainer") {
              const found: HardcodedStringHit[] = [];
              collectHardcodedStrings(valueNode.expression as AstNodeLike | undefined, found);
              for (const item of found) {
                context.report({
                  node: item.node,
                  messageId: "hardcodedAttr",
                  data: {
                    attr: attrName,
                    value: JSON.stringify(item.value.trim().slice(0, 48)),
                  },
                });
              }
            }
          },

          JSXText(node: AstNodeLike) {
            if (typeof node.value !== "string") return;
            if (isIgnorableJsxText(node.value)) return;
            if (hasExcludedJsxAncestor(node)) return;
            context.report({
              node,
              messageId: "hardcodedJsxText",
              data: { value: JSON.stringify(node.value.trim().slice(0, 48)) },
            });
          },

          JSXExpressionContainer(node: AstNodeLike) {
            // Only inspect JSX children expressions (not JSXAttribute values, handled above).
            if (node.parent?.type === "JSXAttribute") return;
            const found: HardcodedStringHit[] = [];
            collectHardcodedStrings(node.expression as AstNodeLike | undefined, found);
            for (const item of found) {
              context.report({
                node: item.node,
                messageId: "hardcodedJsxExpr",
                data: {
                  value: JSON.stringify(item.value.trim().slice(0, 48)),
                },
              });
            }
          },

          CallExpression(node: AstNodeLike) {
            const callee = node.callee as AstNodeLike | undefined;
            const args = (node.arguments as AstNodeLike[] | undefined) ?? [];
            if (!callee || args.length === 0) return;

            if (callee.type === "Identifier" && typeof callee.name === "string" && TOAST_CALLEES.has(callee.name)) {
              const firstArg = args[0];
              if (callee.name === "showUndoToast" && firstArg?.type === "ObjectExpression") {
                const found: HardcodedStringHit[] = [];
                collectObjectStringHits(firstArg, new Set(["title", "description"]), found);
                reportToastHits(context, found);
                return;
              }
              const found: HardcodedStringHit[] = [];
              for (const arg of args.slice(0, 2)) collectHardcodedStrings(arg, found);
              reportToastHits(context, found);
              return;
            }

            const isShowToastCall =
              (callee.type === "Identifier" && callee.name === "showToast") ||
              (callee.type === "MemberExpression" &&
                (callee.property as AstNodeLike | undefined)?.type === "Identifier" &&
                (callee.property as AstNodeLike).name === "showToast");

            if (isShowToastCall) {
              const firstArg = args[0];
              const found: HardcodedStringHit[] = [];
              if (firstArg?.type === "ObjectExpression") {
                collectObjectStringHits(firstArg, NOTIFIER_TEXT_KEYS, found);
              } else {
                collectHardcodedStrings(firstArg, found);
              }
              reportToastHits(context, found);
              return;
            }

            const isNotifierCall =
              callee.type === "MemberExpression" &&
              (callee.object as AstNodeLike | undefined)?.type === "Identifier" &&
              (callee.object as AstNodeLike).name === "inkadeNotifier" &&
              (callee.property as AstNodeLike | undefined)?.type === "Identifier";

            if (isNotifierCall) {
              const found: HardcodedStringHit[] = [];
              const firstArg = args[0];
              if (firstArg?.type === "ObjectExpression") {
                collectObjectStringHits(firstArg, NOTIFIER_TEXT_KEYS, found);
              } else {
                for (const arg of args.slice(0, 2)) collectHardcodedStrings(arg, found);
              }
              reportToastHits(context, found);
              return;
            }

            const isToastCall =
              (callee.type === "Identifier" && callee.name === "toast") ||
              (callee.type === "MemberExpression" &&
                (callee.object as AstNodeLike | undefined)?.type === "Identifier" &&
                (callee.object as AstNodeLike).name === "toast" &&
                (callee.property as AstNodeLike | undefined)?.type === "Identifier" &&
                typeof (callee.property as AstNodeLike).name === "string" &&
                TOAST_MEMBER_METHODS.has((callee.property as AstNodeLike).name as string));

            if (isToastCall) {
              const found: HardcodedStringHit[] = [];
              collectHardcodedStrings(args[0], found);
              reportToastHits(context, found);
            }
          },
        };
      },
    },
  },
};
