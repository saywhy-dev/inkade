import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import {
  getContextFilename,
  getStaticAttrStrings,
  isTestFilePath,
  normalizePath,
  unwrapExpr,
} from "./ast-utils.ts";

const UI_SURFACE_SCOPE_RE =
  /(?:^|\/)(?:packages\/(?:ui|editor)|apps\/(?:web|clipper))\/src\//;

const TASKS_FEATURE_SCOPE_RE = /(?:^|\/)apps\/web\/src\/features\/tasks\//;

const BARE_TEXT_DESTRUCTIVE_RE =
  /(?:^|[\s:!])text-destructive(?:\/(?:[0-9]+|\[[^\]]+\]))?(?=$|\s)/;

const RAW_TAILWIND_PALETTE_RE =
  /(?:^|[\s:!])(?:bg|text|border|ring)-(?:red|rose|pink|fuchsia|purple|violet|indigo|blue|sky|cyan|teal|emerald|green|lime|yellow|amber|orange|slate|gray|zinc|neutral|stone)-[0-9]{2,3}(?:\/[0-9]+)?(?=$|\s)/;

const HOVER_REVEAL_OPACITY_ZERO_RE = /(?:^|\s)(?:[a-z0-9-]+:)*opacity-0(?=$|\s)/;
const HOVER_REVEAL_GROUP_OPACITY_RE =
  /(?:^|\s)(?:[a-z0-9-]+:)*group-hover(?:\/[a-z0-9_-]+)?:opacity-100(?=$|\s)/;
const OUT_OF_FLOW_POSITION_RE = /(?:^|\s)(?:[a-z0-9-]+:)*(?:absolute|fixed)(?=$|\s)/;
const POINTER_EVENTS_NONE_RE = /(?:^|\s)(?:[a-z0-9-]+:)*pointer-events-none(?=$|\s)/;
const POINTER_EVENTS_AUTO_RE =
  /(?:^|\s)(?:[a-z0-9-]+:)*(?:group-hover|group-focus-within|focus-within)(?:\/[a-z0-9_-]+)?:pointer-events-auto(?=$|\s)/;

/**
 * Explicit, monotonically shrink-only allowlist of canonical data/highlight/calendar/slot
 * palette registries that map domain hues onto Tailwind utility scales.
 * New files must use semantic tokens (--primary/--success-text/--warning-text/--destructive-text
 * or SEMANTIC_PALETTE) rather than raw Tailwind color numbers.
 */
const RAW_TAILWIND_PALETTE_ALLOWLIST: readonly string[] = [
  "packages/ui/src/theme/semantic-palette.ts",
  "packages/editor/src/composer/useComposerEditor.ts",
  "packages/editor/src/core/TypographyPopover.tsx",
  "packages/editor/src/core/marginalia-colors.ts",
  "packages/editor/src/outline/outline-editor/outline-inline-rules.ts",
  "packages/editor/src/render/InkadeInlineMarkdown.tsx",
  "packages/editor/src/render/InkadeRichText.tsx",
  "apps/web/src/components/command-palette/command-action-builders.tsx",
  "apps/web/src/components/command-palette/use-waiting-threads-group.tsx",
  "apps/web/src/features/agents/ApprovalAdjustSection.tsx",
  "apps/web/src/features/daily/DailyFocusTasksSection.tsx",
  "apps/web/src/features/daily/DailyReviewCard.tsx",
  "apps/web/src/features/docs/PdfPageCanvas.tsx",
  "apps/web/src/features/docs/PdfStudyViewer.tsx",
  "apps/web/src/features/inbox/InboxQueuePane.tsx",
  "apps/web/src/features/inbox/InboxTriageMetaControls.tsx",
  "apps/web/src/features/inbox/InboxView.tsx",
  "apps/web/src/features/inbox/inbox-kind-registry.ts",
  "apps/web/src/features/library/components/LibraryBoardColumn.tsx",
  "apps/web/src/features/library/components/LibraryGridCard.tsx",
  "apps/web/src/features/library/components/LibraryListRowItem.tsx",
  "apps/web/src/features/shared/TaskSlotIcon.tsx",
  "apps/web/src/features/shared/clip-media.tsx",
  "apps/web/src/features/shared/task-presenters.ts",
  "apps/web/src/features/tasks/TaskSchedulePopover.tsx",
  "apps/web/src/features/tasks/TasksVirtualList.tsx",
  "apps/web/src/features/tasks/components/TaskDetailTrackingSection.tsx",
  "apps/web/src/features/tasks/components/TasksBulkScheduleMenu.tsx",
  "apps/web/src/features/tasks/tasks-board-helpers.ts",
  "apps/web/src/pages/settings/BucketMeter.tsx",
];

function isTestOrHarnessPath(normalizedPath: string): boolean {
  return (
    isTestFilePath(normalizedPath) ||
    /(?:^|\/)(?:test-utils|__tests__|__mocks__)\//.test(normalizedPath)
  );
}

function matchesAllowlistSuffix(normalizedPath: string, allowlist: readonly string[]): boolean {
  return allowlist.some(
    (entry) => normalizedPath === entry || normalizedPath.endsWith(`/${entry}`),
  );
}

function collectClassStringsFromExpr(
  expr: AstNodeLike | null | undefined,
  out: string[],
): void {
  const target = unwrapExpr(expr);
  if (!target) return;
  if (target.type === "Literal" && typeof target.value === "string") {
    out.push(target.value);
    return;
  }
  if (target.type === "TemplateLiteral") {
    const quasis = (target.quasis as AstNodeLike[] | undefined) ?? [];
    for (const q of quasis) {
      const val = q.value as { cooked?: string; raw?: string } | undefined;
      const str = val?.cooked ?? val?.raw ?? "";
      if (str) out.push(str);
    }
    for (const sub of (target.expressions as AstNodeLike[] | undefined) ?? []) {
      collectClassStringsFromExpr(sub, out);
    }
    return;
  }
  if (target.type === "ConditionalExpression") {
    collectClassStringsFromExpr(target.consequent as AstNodeLike | undefined, out);
    collectClassStringsFromExpr(target.alternate as AstNodeLike | undefined, out);
    return;
  }
  if (target.type === "LogicalExpression") {
    collectClassStringsFromExpr(target.left as AstNodeLike | undefined, out);
    collectClassStringsFromExpr(target.right as AstNodeLike | undefined, out);
    return;
  }
  if (target.type === "ArrayExpression") {
    for (const el of (target.elements as AstNodeLike[] | undefined) ?? []) {
      collectClassStringsFromExpr(el, out);
    }
    return;
  }
  if (target.type === "CallExpression") {
    for (const arg of (target.arguments as AstNodeLike[] | undefined) ?? []) {
      collectClassStringsFromExpr(arg, out);
    }
  }
}

function getAllClassNameStrings(openingEl: AstNodeLike): string[] {
  const out = getStaticAttrStrings(openingEl, "className");
  const attrs = (openingEl.attributes as AstNodeLike[] | undefined) ?? [];
  for (const attr of attrs) {
    const nameNode = attr.name as AstNodeLike | undefined;
    if (attr.type !== "JSXAttribute" || nameNode?.name !== "className") continue;
    const valNode = attr.value as AstNodeLike | undefined;
    if (valNode?.type === "JSXExpressionContainer") {
      collectClassStringsFromExpr(valNode.expression as AstNodeLike | undefined, out);
    }
  }
  return out;
}

function getJsxOpeningName(openingEl: AstNodeLike): string {
  const nameNode = openingEl.name as AstNodeLike | undefined;
  if (nameNode?.type === "JSXIdentifier" && typeof nameNode.name === "string") {
    return nameNode.name;
  }
  return "";
}

export const uiHygieneRules: Record<string, EslintRuleModule> = {
  "no-bare-task-textarea": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow raw <Textarea> in task forms under apps/web/src/features/tasks/**; use borderless RichMarkdownComposer instead (D4).",
      },
      schema: [],
      messages: {
        bareTaskTextarea:
          "Do not use bare <Textarea> inside task forms (apps/web/src/features/tasks/**); use RichMarkdownComposer (D4 layered dual-track contract).",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestOrHarnessPath(normalized) || !TASKS_FEATURE_SCOPE_RE.test(normalized)) {
        return {};
      }
      return {
        JSXOpeningElement(node: AstNodeLike) {
          if (getJsxOpeningName(node) === "Textarea") {
            context.report({ node, messageId: "bareTaskTextarea" });
          }
        },
      };
    },
  },

  "no-unsafe-text-destructive": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow bare text-destructive classes that fail dark-mode WCAG contrast; use text-destructive-text instead (W6-01).",
      },
      schema: [],
      messages: {
        unsafeTextDestructive:
          "Do not use bare `text-destructive`; use `text-destructive-text` (or `text-destructive-foreground` on destructive fills) for WCAG AA contrast across light/dark/sepia surfaces.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestOrHarnessPath(normalized) || !UI_SURFACE_SCOPE_RE.test(normalized)) {
        return {};
      }
      const inspectLiteral = (node: AstNodeLike, value: string): void => {
        if (BARE_TEXT_DESTRUCTIVE_RE.test(value)) {
          context.report({ node, messageId: "unsafeTextDestructive" });
        }
      };
      return {
        Literal(node: AstNodeLike) {
          if (typeof node.value === "string") {
            inspectLiteral(node, node.value);
          }
        },
        TemplateElement(node: AstNodeLike) {
          const val = node.value as { cooked?: string; raw?: string } | undefined;
          const str = val?.cooked ?? val?.raw ?? "";
          if (str) inspectLiteral(node, str);
        },
      };
    },
  },

  "no-flow-occupying-hover-opacity": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow in-flow interactive containers that hide via opacity-0 and reveal on group-hover:opacity-100 without out-of-flow absolute/fixed positioning (W2-05 / W6-01).",
      },
      schema: [],
      messages: {
        flowOccupyingHover:
          "Hover-revealed action strip uses `opacity-0` + `group-hover:opacity-100` without `absolute`/`fixed` positioning, reserving empty horizontal space at rest. Position it `absolute` with a gradient fade or make it a non-interactive icon indicator.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestOrHarnessPath(normalized) || !UI_SURFACE_SCOPE_RE.test(normalized)) {
        return {};
      }
      return {
        JSXOpeningElement(node: AstNodeLike) {
          const tag = getJsxOpeningName(node);
          if (tag.endsWith("Icon") || tag === "svg") return;
          const classStrings = getAllClassNameStrings(node);
          if (classStrings.length === 0) return;
          const combined = classStrings.join(" ");
          if (
            !HOVER_REVEAL_OPACITY_ZERO_RE.test(combined) ||
            !HOVER_REVEAL_GROUP_OPACITY_RE.test(combined)
          ) {
            return;
          }
          if (OUT_OF_FLOW_POSITION_RE.test(combined)) return;
          // Pure decorative pointer-events-none indicators that never re-enable pointer-events are safe.
          if (
            POINTER_EVENTS_NONE_RE.test(combined) &&
            !POINTER_EVENTS_AUTO_RE.test(combined)
          ) {
            return;
          }
          context.report({ node, messageId: "flowOccupyingHover" });
        },
      };
    },
  },

  "no-raw-tailwind-palette": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow hardcoded Tailwind color scales (e.g. bg-emerald-500, text-amber-600) outside explicit semantic palette registries (W6-01).",
      },
      schema: [],
      messages: {
        rawTailwindPalette:
          "Do not hardcode raw Tailwind palette scales (e.g. bg-emerald-500 / text-amber-600); use semantic design tokens (--primary, --success-text, --warning-text, --destructive-text) or SEMANTIC_PALETTE.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestOrHarnessPath(normalized) || !UI_SURFACE_SCOPE_RE.test(normalized)) {
        return {};
      }
      if (matchesAllowlistSuffix(normalized, RAW_TAILWIND_PALETTE_ALLOWLIST)) {
        return {};
      }
      const inspectLiteral = (node: AstNodeLike, value: string): void => {
        if (RAW_TAILWIND_PALETTE_RE.test(value)) {
          context.report({ node, messageId: "rawTailwindPalette" });
        }
      };
      return {
        Literal(node: AstNodeLike) {
          if (typeof node.value === "string") {
            inspectLiteral(node, node.value);
          }
        },
        TemplateElement(node: AstNodeLike) {
          const val = node.value as { cooked?: string; raw?: string } | undefined;
          const str = val?.cooked ?? val?.raw ?? "";
          if (str) inspectLiteral(node, str);
        },
      };
    },
  },
};
