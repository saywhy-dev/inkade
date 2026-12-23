"use client";

import type { AdeThreadBinding } from "@inkade/core";
import { HostBrandIcon } from "@inkade/ui/icons";
import {
  mergeAttributes,
  Node,
  NodeViewWrapper,
  type ReactNodeViewProps,
} from "@tiptap/react";
import type React from "react";
import { formatAgentMentionMarkdown } from "../../core/agent-mention.ts";
import { createAtomNodeViewRenderer } from "../../core/extensions/atom-node-view-helpers.ts";
import {
  readStringAttr,
  readTokenString,
} from "../../core/extensions/markdown-node-helpers.ts";

export interface AgentMentionExtensionOptions {
  readonly getBindingById?: ((id: string) => AdeThreadBinding | undefined) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}

function AgentMentionNodeView({
  node,
  extension,
}: ReactNodeViewProps): React.ReactElement {
  const bindingId = readStringAttr(node.attrs, "bindingId");
  const label = readStringAttr(node.attrs, "label", "Agent");
  const opts = extension.options as AgentMentionExtensionOptions;
  const binding = bindingId ? opts.getBindingById?.(bindingId) : undefined;

  const content = (
    <>
      {binding ? (
        <HostBrandIcon className="size-3 shrink-0" kind={binding.adeKind} variant="mono" />
      ) : null}
      <span>@{label}</span>
    </>
  );

  if (binding && opts.onOpenBinding) {
    return (
      <NodeViewWrapper
        as="span"
        className="mx-0.5 inline-flex align-baseline"
        contentEditable={false}
        data-type="agent-mention"
      >
        <button
          className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-primary/25 bg-brand-subtle px-2 py-0.5 text-xs font-medium text-brand-subtle-foreground transition-colors hover:bg-brand-subtle/80"
          data-binding-id={bindingId}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            opts.onOpenBinding?.(binding);
          }}
          type="button"
        >
          {content}
        </button>
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as="span"
      className="mx-0.5 inline-flex align-baseline"
      contentEditable={false}
      data-type="agent-mention"
    >
      <span
        className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-brand-subtle px-2 py-0.5 text-xs font-medium text-brand-subtle-foreground"
        data-binding-id={bindingId}
      >
        {content}
      </span>
    </NodeViewWrapper>
  );
}

/**
 * TipTap inline atom Node extension for structured `@[AgentName](binding:bnd_...)` mentions.
 */
export const AgentMentionExtension = Node.create<AgentMentionExtensionOptions>({
  name: "agentMention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  markdownTokenName: "agentMention",

  addOptions() {
    return {
      getBindingById: undefined,
      onOpenBinding: undefined,
    };
  },

  addAttributes() {
    return {
      bindingId: { default: "" },
      label: { default: "Agent" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-type="agent-mention"]',
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          return {
            bindingId: el.getAttribute("data-binding-id") ?? "",
            label: el.getAttribute("data-label") ?? "Agent",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const bindingId = readStringAttr(HTMLAttributes, "bindingId");
    const label = readStringAttr(HTMLAttributes, "label", "Agent");
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-type": "agent-mention",
        "data-binding-id": bindingId,
        "data-label": label,
      }),
      `@${label}`,
    ];
  },

  renderText({ node }) {
    return `@${readStringAttr(node.attrs, "label", "Agent")}`;
  },

  markdownTokenizer: {
    name: "agentMention",
    level: "inline",
    start(src: string) {
      return src.indexOf("@[");
    },
    tokenize(src: string) {
      const match = /^@\[([^\]\r\n]+)\]\(binding:([A-Za-z0-9_-]+)\)/.exec(src);
      if (!match?.[1] || !match[2]) return undefined;
      return {
        type: "agentMention",
        raw: match[0],
        label: match[1].trim(),
        bindingId: match[2].trim(),
        tokens: [],
      };
    },
  },

  parseMarkdown(token, helpers) {
    return helpers.createNode("agentMention", {
      bindingId: readTokenString(token, "bindingId"),
      label: readTokenString(token, "label", "Agent"),
    });
  },

  renderMarkdown(node) {
    const bindingId = readStringAttr(node.attrs, "bindingId");
    const label = readStringAttr(node.attrs, "label", "Agent");
    return formatAgentMentionMarkdown({ label, bindingId });
  },

  addNodeView() {
    return createAtomNodeViewRenderer(AgentMentionNodeView);
  },
});
