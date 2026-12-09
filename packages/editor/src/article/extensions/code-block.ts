import CodeBlock from "@tiptap/extension-code-block";
import { findChildren, ReactNodeViewRenderer } from "@tiptap/react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { ThemedToken } from "shiki/core";
import { CodeBlockNodeView } from "../node-views/CodeBlockNodeView.tsx";
import {
  ensureCodeTokens,
  resolveShikiLanguage,
  tokenizeCodeSync,
} from "../../core/shiki-highlighter.ts";
import { readStringAttr } from "../../core/extensions/markdown-node-helpers.ts";
import { createFrameSlicedQueue } from "../../core/viewport-deferred.ts";

export const inkadeShikiHighlightKey = new PluginKey<DecorationSet>("inkadeShikiHighlight");

/** Single key contract shared by the viewport observer and the lazy token request. */
export function buildCodeBlockViewportKey(canonicalLang: string, code: string): string {
  return `${canonicalLang}\0${code}`;
}

/**
 * Reads only the code source from a NodeView card. The card header carries the language chip and
 * (once near the viewport) the Copy button; including their text in the key made every async
 * language load miss the viewport set, so the block stayed unhighlighted forever.
 */
export function readCodeBlockSourceText(card: Element): string {
  return (
    card.querySelector("[data-node-view-content]")?.textContent ??
    card.querySelector("code")?.textContent ??
    ""
  );
}

function formatTokenStyle(token: ThemedToken): string | null {
  const htmlStyle = token.htmlStyle;
  if (!htmlStyle) return null;
  const parts: string[] = [];
  for (const [key, value] of Object.entries(htmlStyle)) {
    if (value) {
      parts.push(`${key}:${value}`);
    }
  }
  return parts.length > 0 ? parts.join(";") : null;
}

function appendCodeBlockDecorations(
  blockNode: PMNode,
  blockPos: number,
  tokens: readonly (readonly ThemedToken[])[],
  decorations: Decoration[],
): void {
  const text = blockNode.textContent;
  // ProseMirror codeBlock schema has content "text*", so text length equals content size.
  if (blockNode.content.size !== text.length) return;

  const blockFrom = blockPos + 1;
  const blockEnd = blockFrom + blockNode.content.size;
  let offset = 0;

  for (let lineIdx = 0; lineIdx < tokens.length; lineIdx += 1) {
    const lineTokens = tokens[lineIdx] ?? [];
    for (const token of lineTokens) {
      const len = token.content.length;
      if (len > 0) {
        const from = blockFrom + offset;
        const to = Math.min(blockEnd, from + len);
        const style = formatTokenStyle(token);
        if (style && to > from) {
          decorations.push(
            Decoration.inline(from, to, {
              class: "inkade-shiki-token",
              style,
            }),
          );
        }
        offset += len;
      }
    }

    if (offset < text.length) {
      if (text.charCodeAt(offset) === 13 && text.charCodeAt(offset + 1) === 10) {
        offset += 2;
      } else if (text.charCodeAt(offset) === 10) {
        offset += 1;
      }
    }
  }
}

function createShikiHighlightPlugin(options: {
  readonly name: string;
  readonly defaultLanguage: string | null | undefined;
}): Plugin {
  let activeView: EditorView | null = null;
  const pendingBlockLoads = new Set<string>();
  /** Code keys whose DOM card is near the viewport. Off-screen blocks stay as plain text. */
  const nearViewportKeys = new Set<string>();
  const activatedCards = new WeakSet<Element>();
  /** Last viewport key registered for an activated card, so in-place language/content edits are detected. */
  const activeCardKeys = new WeakMap<Element, string>();
  let observer: IntersectionObserver | null = null;
  let cardAttributeObserver: MutationObserver | null = null;
  const scheduleTokenLoad = createFrameSlicedQueue(2);

  const requestLanguageHighlight = (code: string, language: string, force = false): void => {
    const canonical = resolveShikiLanguage(language);
    if (canonical === "plaintext" || canonical === "mermaid" || !code) return;
    const dedupeKey = buildCodeBlockViewportKey(canonical, code);
    if (pendingBlockLoads.has(dedupeKey)) return;
    // `force` is used for an in-place language/content change on a block already in the open
    // document: the user just edited it, so it no longer depends on the viewport card gate.
    if (!force && !nearViewportKeys.has(dedupeKey)) return;
    pendingBlockLoads.add(dedupeKey);

    void scheduleTokenLoad(async () => {
      await ensureCodeTokens(code, canonical);
    })
      .then(() => {
        if (!activeView || activeView.isDestroyed) return;
        const tr = activeView.state.tr
          .setMeta(inkadeShikiHighlightKey, true)
          .setMeta("addToHistory", false);
        activeView.dispatch(tr);
      })
      .catch((error) => {
        console.warn("[inkade/editor] failed to load Shiki code highlight tokens:", error);
      })
      .finally(() => {
        pendingBlockLoads.delete(dedupeKey);
      });
  };

  const buildDecorations = (doc: PMNode, forcedKeys?: ReadonlySet<string>): DecorationSet => {
    const decorations: Decoration[] = [];
    const blocks = findChildren(doc, (node) => node.type.name === options.name);

    for (const block of blocks) {
      const attrLang = readStringAttr(block.node.attrs, "language").trim();
      const rawLanguage = attrLang || options.defaultLanguage || "plaintext";
      const canonical = resolveShikiLanguage(rawLanguage);
      if (canonical === "plaintext" || canonical === "mermaid") continue;

      const text = block.node.textContent;
      if (!text) continue;

      const tokens = tokenizeCodeSync(text, canonical);
      if (tokens) {
        appendCodeBlockDecorations(block.node, block.pos, tokens, decorations);
      } else {
        requestLanguageHighlight(
          text,
          canonical,
          forcedKeys?.has(buildCodeBlockViewportKey(canonical, text)) === true,
        );
      }
    }

    return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty;
  };

  return new Plugin<DecorationSet>({
    key: inkadeShikiHighlightKey,
    view(editorView) {
      activeView = editorView;

      const cardViewportKey = (card: HTMLElement): string | null => {
        const canonical = resolveShikiLanguage(card.getAttribute("data-language") ?? "plaintext");
        if (canonical === "plaintext" || canonical === "mermaid") return null;
        return buildCodeBlockViewportKey(canonical, readCodeBlockSourceText(card));
      };

      const observeCards = (view: EditorView): void => {
        const cards = view.dom.querySelectorAll<HTMLElement>('[data-type="inkade-code-block"]');
        if (typeof IntersectionObserver === "undefined") {
          for (const card of cards) {
            const key = cardViewportKey(card);
            if (key) {
              nearViewportKeys.add(key);
              activeCardKeys.set(card, key);
              activatedCards.add(card);
            }
          }
          return;
        }
        if (!observer) {
          observer = new IntersectionObserver(
            (entries) => {
              let changed = false;
              for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                const card = entry.target as HTMLElement;
                const key = cardViewportKey(card);
                if (key) {
                  nearViewportKeys.add(key);
                  activeCardKeys.set(card, key);
                }
                activatedCards.add(card);
                observer?.unobserve(card);
                changed = true;
              }
              if (changed && !editorView.isDestroyed) {
                editorView.dispatch(
                  editorView.state.tr
                    .setMeta(inkadeShikiHighlightKey, true)
                    .setMeta("addToHistory", false),
                );
              }
            },
            { rootMargin: "600px 0px" },
          );
        }
        const changedActivatedCards: string[] = [];
        for (const card of cards) {
          if (activatedCards.has(card)) {
            // An activated card is never re-observed, but its language or source text can change
            // in place (e.g. TypeScript -> Kotlin). Register the new key so the pending async
            // Shiki load is no longer rejected by the viewport gate, and drop the stale key.
            const nextKey = cardViewportKey(card);
            const previousKey = activeCardKeys.get(card);
            if (nextKey !== (previousKey ?? null)) {
              if (previousKey !== undefined) nearViewportKeys.delete(previousKey);
              if (nextKey !== null) {
                nearViewportKeys.add(nextKey);
                activeCardKeys.set(card, nextKey);
              } else {
                activeCardKeys.delete(card);
              }
              changedActivatedCards.push(nextKey ?? "");
            }
            continue;
          }
          observer.observe(card);
        }
        if (changedActivatedCards.length > 0 && !view.isDestroyed) {
          // Rebuild decorations outside the view-update call to avoid dispatch re-entrancy.
          queueMicrotask(() => {
            if (view.isDestroyed) return;
            view.dispatch(
              view.state.tr.setMeta(inkadeShikiHighlightKey, true).setMeta("addToHistory", false),
            );
          });
        }
      };
      observeCards(editorView);

      /**
       * NodeView cards can rewrite `data-language` during an in-place React render without an
       * accompanying ProseMirror transaction. Watch that attribute so an already-activated card
       * switching to a not-yet-loaded grammar still registers its viewport key and highlights.
       */
      if (typeof MutationObserver !== "undefined") {
        cardAttributeObserver = new MutationObserver(() => {
          if (!activeView || activeView.isDestroyed) return;
          observeCards(activeView);
        });
        cardAttributeObserver.observe(editorView.dom, {
          subtree: true,
          attributes: true,
          attributeFilter: ["data-language"],
        });
      }

      return {
        update(view) {
          activeView = view;
          observeCards(view);
        },
        destroy() {
          observer?.disconnect();
          observer = null;
          cardAttributeObserver?.disconnect();
          cardAttributeObserver = null;
          nearViewportKeys.clear();
          if (activeView === editorView) {
            activeView = null;
          }
        },
      };
    },
    state: {
      init: (_, { doc }) => buildDecorations(doc),
      apply: (transaction, decorationSet, oldState, newState) => {
        if (transaction.getMeta(inkadeShikiHighlightKey)) {
          return buildDecorations(newState.doc);
        }
        if (!transaction.docChanged) {
          return decorationSet;
        }

        const oldBlocks = findChildren(oldState.doc, (node) => node.type.name === options.name);
        const newBlocks = findChildren(newState.doc, (node) => node.type.name === options.name);
        const blocksChanged =
          oldBlocks.length !== newBlocks.length ||
          oldBlocks.some((oldBlock, index) => oldBlock.node !== newBlocks[index]?.node);

        if (blocksChanged) {
          /**
           * An in-place edit of an already-rendered block (same block count, at least one changed)
           * is a user-visible interaction: force its new language key past the viewport gate so
           * switching TypeScript -> Kotlin highlights immediately even if the card was already
           * unobserved. A wholesale document replacement (block count change, e.g. opening a
           * different note) must keep the lazy viewport gate intact.
           */
          const forcedKeys = new Set<string>();
          if (oldBlocks.length === newBlocks.length) {
            newBlocks.forEach((block, index) => {
              if (block.node === oldBlocks[index]?.node) return;
              const attrLang = readStringAttr(block.node.attrs, "language").trim();
              const canonical = resolveShikiLanguage(attrLang || options.defaultLanguage || "plaintext");
              if (canonical === "plaintext" || canonical === "mermaid") return;
              const text = block.node.textContent;
              if (text) forcedKeys.add(buildCodeBlockViewportKey(canonical, text));
            });
          }
          return buildDecorations(newState.doc, forcedKeys);
        }
        return decorationSet.map(transaction.mapping, transaction.doc);
      },
    },
    props: {
      decorations(state) {
        return inkadeShikiHighlightKey.getState(state);
      },
    },
  });
}

export function pickBacktickFence(codeBody: string): string {
  let maxRun = 2;
  const matches = codeBody.match(/`+/g);
  if (matches) {
    for (const run of matches) {
      if (run.length > maxRun) {
        maxRun = run.length;
      }
    }
  }
  return "`".repeat(maxRun + 1);
}

export const InkadeCodeBlockExtension = CodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockNodeView);
  },

  renderMarkdown(node, h) {
    const language = readStringAttr(node.attrs, "language").trim();
    if (!node.content || node.content.length === 0) {
      return `\`\`\`${language}\n\n\`\`\``;
    }
    const body = h.renderChildren(node.content);
    const fence = pickBacktickFence(body);
    return `${fence}${language}\n${body}\n${fence}`;
  },

  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() ?? []),
      createShikiHighlightPlugin({
        name: this.name,
        defaultLanguage: this.options.defaultLanguage,
      }),
    ];
  },
}).configure({
  defaultLanguage: "plaintext",
  exitOnTripleEnter: true,
  exitOnArrowDown: true,
});
