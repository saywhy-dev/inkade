import { t } from "@inkade/i18n";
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
  readonly sampleValues?: Readonly<Record<string, string>> | undefined;
  readonly onVariableClick?: ((event: ClickedTemplateVariableEvent) => void) | undefined;
}

const TEMPLATE_DECORATION_KEY = new PluginKey<DecorationSet>("inkadeTemplateTokenDecoration");
const OPEN_CONTROL_RE = /^\{%-?\s*(if|unless|for|case)\b/;
const MID_CONTROL_RE = /^\{%-?\s*(else|elsif|when)\b/;
const CLOSE_CONTROL_RE = /^\{%-?\s*end(if|unless|for|case)\b/;
const MD_HEADING_RE = /^(#{1,6}\s+)/;
const MD_QUOTE_RE = /^(>\s?)/;
const MD_LIST_RE = /^(\s*(?:[-*+]|\d+\.)\s+)/;

function resolveVariableTooltip(
  inner: string,
  variables: readonly TemplateVariableSpec[],
  sampleValues?: Readonly<Record<string, string>>,
): { readonly label: string; readonly tooltip: string; readonly hasFilters: boolean } {
  const parsed = parseVariableExpression(inner);
  const root = parsed.root;
  const spec = variables.find((v) => v.token === root);
  // The runtime `t` reads the active locale on every call, so decorations stay in sync with the
  // current language without rebuilding the extension (which would remount the editor).
  const baseLabel = spec ? t(spec.labelKey) : root;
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
  let blockDepth = 0;

  doc.forEach((paragraph, offset) => {
    const lineText = paragraph.textContent;
    const trimmed = lineText.trim();
    const tokens = lineText ? parseTemplateTokens(lineText) : [];

    // Compute control-block nesting visually without modifying source whitespace
    const startsWithClose = CLOSE_CONTROL_RE.test(trimmed);
    const startsWithMid = MID_CONTROL_RE.test(trimmed);
    const displayDepth = startsWithClose || startsWithMid ? Math.max(0, blockDepth - 1) : blockDepth;

    const lineClasses: string[] = ["inkade-tpl-line"];
    if (displayDepth > 0) {
      lineClasses.push("inkade-tpl-block-line");
    }

    const textStart = offset + 1;
    const headingMatch = MD_HEADING_RE.exec(lineText);
    const quoteMatch = !headingMatch ? MD_QUOTE_RE.exec(lineText) : null;
    const listMatch = !headingMatch && !quoteMatch ? MD_LIST_RE.exec(lineText) : null;

    if (headingMatch) {
      lineClasses.push("inkade-tpl-md-heading");
      decorations.push(
        Decoration.inline(textStart, textStart + headingMatch[1]!.length, {
          class: "inkade-tpl-md-syntax",
        }),
      );
    } else if (quoteMatch) {
      lineClasses.push("inkade-tpl-md-quote");
      decorations.push(
        Decoration.inline(textStart, textStart + quoteMatch[1]!.length, {
          class: "inkade-tpl-md-syntax",
        }),
      );
    } else if (listMatch) {
      decorations.push(
        Decoration.inline(textStart, textStart + listMatch[1]!.length, {
          class: "inkade-tpl-md-syntax",
        }),
      );
    }

    decorations.push(
      Decoration.node(offset, offset + paragraph.nodeSize, {
        class: lineClasses.join(" "),
        ...(displayDepth > 0 ? { "data-tpl-depth": String(Math.min(3, displayDepth)) } : {}),
      }),
    );

    for (const token of tokens) {
      const from = textStart + token.start;
      const to = textStart + token.end;
      if (token.kind === "variable") {
        const info = resolveVariableTooltip(
          token.inner,
          options.variables,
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
        if (OPEN_CONTROL_RE.test(token.raw)) {
          blockDepth += 1;
        } else if (CLOSE_CONTROL_RE.test(token.raw)) {
          blockDepth = Math.max(0, blockDepth - 1);
        }
      }
    }
  });

  return DecorationSet.create(doc, decorations);
}

/**
 * Lossless Tiptap / ProseMirror extension that highlights Liquid variables (`{{var}}`),
 * AI prompts (`{{"..."}}`), control flow blocks (`{% if %}`), and Markdown structural cues
 * while keeping underlying text 100% raw Liquid + Markdown line-for-line.
 */
export const TemplateTokenDecorationExtension = Extension.create<TemplateSemanticExtensionOptions>({
  name: "inkadeTemplateTokenDecoration",

  addOptions() {
    return {
      variables: [],
      sampleValues: undefined,
      onVariableClick: undefined,
    };
  },

  addKeyboardShortcuts() {
    return {
      Tab: () => this.editor.commands.insertContent("  "),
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
