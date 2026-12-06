import { Extension } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  parseTemplateTokens,
  parseVariableExpression,
  type TemplateVariableSpec,
} from "./template-catalog.ts";

export interface ClickedTemplateVariableEvent {
  readonly from: number;
  readonly to: number;
  readonly raw: string;
  readonly inner: string;
  readonly anchorRect: DOMRect;
}

export interface TemplateSemanticExtensionOptions {
  readonly variables: readonly TemplateVariableSpec[];
  readonly locale: "zh" | "en";
  readonly sampleValues?: Readonly<Record<string, string>> | undefined;
  readonly onVariableClick?: ((event: ClickedTemplateVariableEvent) => void) | undefined;
}

const TEMPLATE_DECORATION_KEY = new PluginKey<DecorationSet>("inkadeTemplateTokenDecoration");

function resolveVariableTooltip(
  inner: string,
  variables: readonly TemplateVariableSpec[],
  locale: "zh" | "en",
  sampleValues?: Readonly<Record<string, string>>,
): { readonly label: string; readonly tooltip: string; readonly hasFilters: boolean } {
  const parsed = parseVariableExpression(inner);
  const root = parsed.root;
  const spec = variables.find((v) => v.token === root);
  const baseLabel = spec ? (locale === "zh" ? spec.labelZh : spec.labelEn) : root;
  const sample = sampleValues?.[root] ?? spec?.sample ?? "";
  const filterSuffix =
    parsed.filters.length > 0 ? ` · ${parsed.filters.map((f) => f.name).join(" → ")}` : "";
  const tooltip = sample ? `${baseLabel}${filterSuffix} — ${sample}` : `${baseLabel}${filterSuffix}`;
  return {
    label: baseLabel,
    tooltip,
    hasFilters: parsed.filters.length > 0,
  };
}

function buildTemplateDecorations(
  doc: ProseMirrorNode,
  options: TemplateSemanticExtensionOptions,
): DecorationSet {
  const decorations: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return true;
    const tokens = parseTemplateTokens(node.text);
    for (const token of tokens) {
      const from = pos + token.start;
      const to = pos + token.end;
      if (token.kind === "variable") {
        const info = resolveVariableTooltip(
          token.inner,
          options.variables,
          options.locale,
          options.sampleValues,
        );
        decorations.push(
          Decoration.inline(from, to, {
            class: info.hasFilters
              ? "inkade-tpl-token inkade-tpl-var inkade-tpl-var-filtered"
              : "inkade-tpl-token inkade-tpl-var",
            title: info.tooltip,
            "data-tpl-kind": "variable",
            "data-tpl-from": String(from),
            "data-tpl-to": String(to),
            "data-tpl-expr": token.inner,
            "data-tpl-raw": token.raw,
          }),
        );
      } else if (token.kind === "prompt") {
        decorations.push(
          Decoration.inline(from, to, {
            class: "inkade-tpl-token inkade-tpl-prompt",
            title: `AI Prompt: ${token.inner}`,
            "data-tpl-kind": "prompt",
          }),
        );
      } else {
        decorations.push(
          Decoration.inline(from, to, {
            class: "inkade-tpl-token inkade-tpl-control",
            title: token.raw,
            "data-tpl-kind": "control",
          }),
        );
      }
    }
    return true;
  });

  return DecorationSet.create(doc, decorations);
}

/**
 * Tiptap / ProseMirror extension that semantically highlights Liquid variables (`{{var}}`),
 * AI prompt directives (`{{"..."}}`), and control tags (`{% if %}`) as interactive inline pills
 * while keeping the underlying text 100% lossless Liquid + Markdown.
 */
export const TemplateTokenDecorationExtension = Extension.create<TemplateSemanticExtensionOptions>({
  name: "inkadeTemplateTokenDecoration",

  addOptions() {
    return {
      variables: [],
      locale: "zh",
      sampleValues: undefined,
      onVariableClick: undefined,
    };
  },

  addKeyboardShortcuts() {
    return {
      Tab: () => {
        // Insert 2 spaces for clean template indentation instead of losing focus
        return this.editor.commands.insertContent("  ");
      },
    };
  },

  addProseMirrorPlugins() {
    const extOptions = this.options;
    return [
      new Plugin<DecorationSet>({
        key: TEMPLATE_DECORATION_KEY,
        state: {
          init: (_config, state) => buildTemplateDecorations(state.doc, extOptions),
          apply: (tr, prev, _oldState, newState) =>
            tr.docChanged ? buildTemplateDecorations(newState.doc, extOptions) : prev,
        },
        props: {
          decorations: (state) => TEMPLATE_DECORATION_KEY.getState(state),
          handleClickOn: (_view, _pos, _node, _nodePos, event) => {
            if (!extOptions.onVariableClick) return false;
            const target = event.target as HTMLElement | null;
            const pill = target?.closest<HTMLElement>('[data-tpl-kind="variable"]');
            if (!pill) return false;
            const from = Number(pill.dataset.tplFrom);
            const to = Number(pill.dataset.tplTo);
            const inner = pill.dataset.tplExpr ?? "";
            const raw = pill.dataset.tplRaw ?? "";
            if (!Number.isFinite(from) || !Number.isFinite(to) || !raw) return false;
            extOptions.onVariableClick({
              from,
              to,
              raw,
              inner,
              anchorRect: pill.getBoundingClientRect(),
            });
            return true;
          },
        },
      }),
    ];
  },
});
