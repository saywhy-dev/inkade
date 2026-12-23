import { parseInkadePendingPayload, serializeInkadePendingPayload, INKADE_PENDING_STATUSES } from "@inkade/core/editor-lite";
import type { InkadePendingStatus } from "@inkade/core";
import { mergeAttributes, Node } from "@tiptap/react";
import { createAtomNodeViewRenderer } from "../../core/extensions/atom-node-view-helpers.ts";
import {
  readStringAttr,
  readTokenString,
} from "../../core/extensions/markdown-node-helpers.ts";
import { InkadePendingNodeView } from "../node-views/InkadePendingNodeView.tsx";

function normalizePendingStatus(raw: unknown): InkadePendingStatus {
  return raw === "queued" || raw === "error" ? raw : "generating";
}

export const InkadePendingExtension = Node.create({
  name: "inkadePending",
  group: "block",
  atom: true,
  selectable: true,
  markdownTokenName: "inkadePending",

  addAttributes() {
    return {
      pendingId: { default: "" },
      label: { default: "" },
      bindingId: { default: "" },
      status: { default: INKADE_PENDING_STATUSES.byKey.Generating satisfies InkadePendingStatus },
      rawBody: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="inkade-pending"]',
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          return {
            pendingId: el.getAttribute("data-pending-id") ?? "",
            label: el.getAttribute("data-label") ?? "",
            bindingId: el.getAttribute("data-binding-id") ?? "",
            status: normalizePendingStatus(el.getAttribute("data-status")),
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const pendingId = readStringAttr(HTMLAttributes, "pendingId");
    const label = readStringAttr(HTMLAttributes, "label");
    const bindingId = readStringAttr(HTMLAttributes, "bindingId");
    const status = normalizePendingStatus(HTMLAttributes.status);
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "inkade-pending",
        "data-pending-id": pendingId,
        "data-label": label,
        ...(bindingId ? { "data-binding-id": bindingId } : {}),
        "data-status": status,
      }),
    ];
  },

  markdownTokenizer: {
    name: "inkadePending",
    level: "block",
    start(src: string) {
      return src.search(/^`{3,}inkade-pending(?=[ \t]*(?:\r?\n|$))/m);
    },
    tokenize(src: string) {
      const nonEmptyMatch = /^(`{3,})inkade-pending[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*(?:\r?\n+|$)/.exec(
        src,
      );
      const emptyMatch = nonEmptyMatch
        ? null
        : /^(`{3,})inkade-pending[ \t]*\r?\n\1[ \t]*(?:\r?\n+|$)/.exec(src);
      const match = nonEmptyMatch ?? emptyMatch;
      if (!match) return undefined;
      const body = nonEmptyMatch ? (nonEmptyMatch[2] ?? "") : "";
      const parsed = parseInkadePendingPayload(body);
      return {
        type: "inkadePending",
        raw: match[0],
        pendingId: parsed.id,
        label: parsed.label,
        bindingId: parsed.bindingId ?? "",
        status: parsed.status,
        rawBody: body.replace(/\r?\n$/, ""),
        tokens: [],
      };
    },
  },

  parseMarkdown(token, helpers) {
    return helpers.createNode("inkadePending", {
      pendingId: readTokenString(token, "pendingId"),
      label: readTokenString(token, "label"),
      bindingId: readTokenString(token, "bindingId"),
      status: normalizePendingStatus(readTokenString(token, "status", "generating")),
      rawBody: readTokenString(token, "rawBody"),
    });
  },

  renderMarkdown(node) {
    const pendingId = readStringAttr(node.attrs, "pendingId").trim();
    const label = readStringAttr(node.attrs, "label").trim();
    const bindingId = readStringAttr(node.attrs, "bindingId").trim() || undefined;
    const status = normalizePendingStatus(node.attrs?.status);
    const body = pendingId
      ? serializeInkadePendingPayload({ id: pendingId, label, bindingId, status })
      : readStringAttr(node.attrs, "rawBody").trimEnd();
    return `\`\`\`inkade-pending\n${body}\n\`\`\``;
  },

  addNodeView() {
    return createAtomNodeViewRenderer(InkadePendingNodeView);
  },
});
