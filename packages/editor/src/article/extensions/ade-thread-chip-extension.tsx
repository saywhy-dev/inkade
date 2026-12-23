"use client";

import {
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  DEFAULT_HOST_KIND,
  normalizeHostKind,
  ADE_THREAD_STATUSES,
  CORE_ENTITY_TYPES,
} from "@inkade/core/pure";
import type { AdeKind, AdeThreadBinding, AdeThreadStatus } from "@inkade/core";
import { t as translate, useInkadeTranslation } from "@inkade/i18n";
import {
  mergeAttributes,
  Node,
  NodeViewWrapper,
  type ReactNodeViewProps,
} from "@tiptap/react";
import type React from "react";
import { AdeThreadChip } from "../../core/AdeThreadChip.tsx";
import { createAtomNodeViewRenderer } from "../../core/extensions/atom-node-view-helpers.ts";
import {
  readStringAttr,
  readTokenString,
} from "../../core/extensions/markdown-node-helpers.ts";

const INLINE_FALLBACK_BINDING_ID = "ade_inline";
const INLINE_FALLBACK_WORKSPACE_ID = "ws_inline";
const INLINE_FALLBACK_SPACE_ID = "spc_inline";
const INLINE_FALLBACK_DOCUMENT_ID = "doc_inline";
const INLINE_FALLBACK_THREAD_ID = "thread";

function normalizeThreadStatus(raw: string): AdeThreadStatus {
  switch (raw) {
    case "running":
    case "waiting_input":
    case "completed":
    case "failed":
    case "archived":
    case "canceled":
    case "expired":
      return raw;
    default:
      return ADE_THREAD_STATUSES.byKey.Queued;
  }
}

export interface AdeThreadChipExtensionOptions {
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly getBindingById?: ((id: string) => AdeThreadBinding | undefined) | undefined;
}

function AdeThreadChipNodeView({
  node,
  extension,
}: ReactNodeViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const bindingId = readStringAttr(node.attrs, "bindingId");
  const adeKind = normalizeHostKind(node.attrs?.adeKind);
  const status = normalizeThreadStatus(readStringAttr(node.attrs, "status", "queued"));
  const title = readStringAttr(node.attrs, "title") || t("editor.defaultThreadTitle");
  const externalThreadId =
    readStringAttr(node.attrs, "externalThreadId") || bindingId || INLINE_FALLBACK_THREAD_ID;
  const opts = extension.options as AdeThreadChipExtensionOptions;
  const resolved = bindingId ? opts.getBindingById?.(bindingId) : undefined;

  const now = new Date().toISOString();
  const binding: AdeThreadBinding = resolved ?? {
    id: asThreadBindingId(bindingId || INLINE_FALLBACK_BINDING_ID),
    workspaceId: asWorkspaceId(INLINE_FALLBACK_WORKSPACE_ID),
    spaceId: asSpaceId(INLINE_FALLBACK_SPACE_ID),
    target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: INLINE_FALLBACK_DOCUMENT_ID },
    targetTitle: null,
    anchor: null,
    adeKind,
    externalWorkspaceId: null,
    externalThreadId,
    deepLink: null,
    title,
    status,
    lastSummary: null,
    unreadResult: false,
    lastSyncedAt: now,
    createdAt: now,
    createdByTokenId: null,
    tokenScopeSummary: null,
    runningSince: null,
    parentBindingId: null,
    progressSteps: [],
    activities: [],
    pendingApproval: null,
    steeringQueue: [],
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
  };

  return (
    <NodeViewWrapper
      as="span"
      className="mx-1 inline-flex align-middle"
      contentEditable={false}
      data-type="ade-thread-chip"
    >
      <AdeThreadChip binding={binding} compact onOpenInAde={opts.onOpenBinding} />
    </NodeViewWrapper>
  );
}

/**
 * Custom Tiptap inline Node extension embedding interactive `AdeThreadChip`s
 * directly inside rich-text articles with 100% lossless Markdown roundtrip.
 */
export const AdeThreadChipExtension = Node.create<AdeThreadChipExtensionOptions>({
  name: "adeThreadChip",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  markdownTokenName: "adeThreadChip",

  addOptions() {
    return {
      onOpenBinding: undefined,
      getBindingById: undefined,
    };
  },

  addAttributes() {
    return {
      bindingId: { default: "" },
      adeKind: { default: DEFAULT_HOST_KIND satisfies AdeKind },
      status: { default: ADE_THREAD_STATUSES.byKey.Queued satisfies AdeThreadStatus },
      title: { default: "" },
      externalThreadId: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-type="ade-thread-chip"]',
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          return {
            bindingId: el.getAttribute("data-binding-id") ?? "",
            adeKind: normalizeHostKind(el.getAttribute("data-ade-kind")),
            title: el.getAttribute("data-title") ?? "",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-type": "ade-thread-chip",
        "data-binding-id": readStringAttr(HTMLAttributes, "bindingId"),
        "data-ade-kind": normalizeHostKind(HTMLAttributes.adeKind),
        "data-title": readStringAttr(HTMLAttributes, "title") || translate("editor.defaultThreadTitle"),
      }),
    ];
  },

  markdownTokenizer: {
    name: "adeThreadChip",
    level: "inline",
    start(src: string) {
      return src.indexOf("[[ade:");
    },
    tokenize(src: string) {
      const match = /^\[\[ade:([^:|\]]+):([^|\]]+)\|([^\]]+)\]\]/.exec(src);
      if (!match || !match[1] || !match[2] || !match[3]) return undefined;
      return {
        type: "adeThreadChip",
        raw: match[0],
        bindingId: match[1].trim(),
        adeKind: normalizeHostKind(match[2].trim()),
        title: match[3].trim(),
        tokens: [],
      };
    },
  },

  parseMarkdown(token, helpers) {
    return helpers.createNode("adeThreadChip", {
      bindingId: readTokenString(token, "bindingId"),
      adeKind: normalizeHostKind(readTokenString(token, "adeKind")),
      title: readTokenString(token, "title"),
    });
  },

  renderMarkdown(node) {
    const bindingId = readStringAttr(node.attrs, "bindingId");
    const title = (readStringAttr(node.attrs, "title").trim() || translate("editor.defaultThreadTitle")).replace(
      /\]/g,
      "",
    );
    const adeKind = normalizeHostKind(node.attrs?.adeKind);
    return `[[ade:${bindingId}:${adeKind}|${title}]]`;
  },

  addNodeView() {
    return createAtomNodeViewRenderer(AdeThreadChipNodeView);
  },
});
