"use client";

import {
  asDocumentId,
  formatDocumentWikilinkTarget,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentKind,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  cn,
  DocumentKindIcon,
  PreviewCard,
  PreviewCardPopup,
  PreviewCardTrigger,
} from "@inkade/ui";
import {
  type Editor,
  mergeAttributes,
  Node,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import type React from "react";
import { useMemo } from "react";
import { useEditorSurface, type EditorWorkspaceDocSummary } from "../article/context.tsx";
import { parseWikilinkInner } from "../markdown/syntax.ts";
import {
  DocumentHoverPreviewCard,
  type DocumentHoverPreviewDoc,
} from "../render/DocumentHoverPreviewCard.tsx";

export interface DocMentionAttrs {
  readonly id: string;
  readonly kind: DocumentKind;
  readonly title: string;
  readonly slug: string;
  readonly spaceId: string;
}

export interface InkadeDocMentionOptions {
  readonly onOpenDocument?: ((docId: DocumentId, event?: React.MouseEvent) => void) | undefined;
}

function normalizeDocKind(raw: unknown): DocumentKind {
  if (raw === "outline" || raw === "clip") return raw;
  return "article";
}

function DocMentionNodeView({ node, selected }: ReactNodeViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { onCreateMissingDoc, onOpenDocument, spaces, workspaceDocs } = useEditorSurface();
  const id = String(node.attrs?.id ?? "");
  const kind = normalizeDocKind(node.attrs?.kind);
  const title = String(node.attrs?.title ?? "");
  const slug = String(node.attrs?.slug ?? "");
  const spaceId = String(node.attrs?.spaceId ?? "");

  const matchedDoc = useMemo<DocumentHoverPreviewDoc>(
    () => {
      const fromWorkspace = workspaceDocs.find((d) => d.id === id);
      if (fromWorkspace) return fromWorkspace;
      return {
        id,
        kind,
        title,
        slug,
        spaceId: spaceId || undefined,
      };
    },
    [id, kind, slug, spaceId, title, workspaceDocs],
  );

  const matchedSpace = useMemo(
    () => (matchedDoc.spaceId ? spaces.find((s) => s.id === matchedDoc.spaceId) : undefined),
    [matchedDoc.spaceId, spaces],
  );

  const displayTitle = resolveDocumentDisplayTitle(matchedDoc, t("common.untitled"));

  return (
    <NodeViewWrapper
      as="span"
      className="inline"
      contentEditable={false}
      data-doc-id={id}
      data-type="inkade-doc-mention"
    >
      <PreviewCard>
        <PreviewCardTrigger
          delay={220}
          render={
            <button
              className={cn(
                "mx-0.5 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm bg-brand-subtle/80 px-1.5 py-[1px] align-baseline text-[0.92em] font-medium text-brand-subtle-foreground transition-colors hover:bg-brand-subtle",
                selected && "outline-1 outline-primary/60",
              )}
              onClick={(e) => {
                if (!id || !onOpenDocument) return;
                e.preventDefault();
                e.stopPropagation();
                onOpenDocument(asDocumentId(id));
              }}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              type="button"
            />
          }
        >
          <DocumentKindIcon className="shrink-0" kind={matchedDoc.kind} size="xs" />
          <span className="max-w-52 truncate">{displayTitle}</span>
        </PreviewCardTrigger>
        <PreviewCardPopup align="start" className="not-typeset w-76">
          <DocumentHoverPreviewCard
            compact
            doc={matchedDoc}
            onCreateMissingDoc={onCreateMissingDoc}
            onOpenDocument={
              onOpenDocument ? (docId) => onOpenDocument(asDocumentId(docId)) : undefined
            }
            space={matchedSpace}
          />
        </PreviewCardPopup>
      </PreviewCard>
    </NodeViewWrapper>
  );
}

/**
 * Atomic inline `@Document` mention node rendered inside `RichMarkdownComposer`
 * (and compatible with ProseMirror serialization to canonical `[[...]]` wikilinks).
 */
export const InkadeDocMentionExtension = Node.create<InkadeDocMentionOptions>({
  name: "inkadeDocMention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addOptions() {
    return {
      onOpenDocument: undefined,
    };
  },

  addAttributes() {
    return {
      id: { default: "" },
      kind: { default: "article" satisfies DocumentKind },
      title: { default: "" },
      slug: { default: "" },
      spaceId: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-type="inkade-doc-mention"]',
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          return {
            id: el.getAttribute("data-doc-id") ?? "",
            kind: normalizeDocKind(el.getAttribute("data-doc-kind")),
            title: el.getAttribute("data-doc-title") ?? "",
            slug: el.getAttribute("data-doc-slug") ?? "",
            spaceId: el.getAttribute("data-space-id") ?? "",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const title = String(HTMLAttributes.title ?? "");
    const slug = String(HTMLAttributes.slug ?? "");
    const label = resolveDocumentDisplayTitle({ title, excerpt: "" }, slug || "Untitled");
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-type": "inkade-doc-mention",
        "data-doc-id": String(HTMLAttributes.id ?? ""),
        "data-doc-kind": normalizeDocKind(HTMLAttributes.kind),
        "data-doc-title": title,
        "data-doc-slug": slug,
        "data-space-id": String(HTMLAttributes.spaceId ?? ""),
      }),
      `@${label}`,
    ];
  },

  renderText({ node }) {
    const title = String(node.attrs?.title ?? "");
    const slug = String(node.attrs?.slug ?? "");
    const label = resolveDocumentDisplayTitle({ title, excerpt: "" }, slug || "Untitled");
    return `@${label}`;
  },

  renderMarkdown(node) {
    const title = String(node.attrs?.title ?? "");
    const slug = String(node.attrs?.slug ?? "");
    return formatDocumentWikilinkTarget({ title, slug });
  },

  addNodeView() {
    return ReactNodeViewRenderer(DocMentionNodeView);
  },
});

/**
 * Extracts deduplicated referenced `DocumentId` strings from a TipTap `Editor`
 * across both explicit `inkadeDocMention` nodes and matching `[[wikilink]]` nodes.
 */
export function extractMentionedDocIds(
  editor: Editor | null | undefined,
  workspaceDocs?: readonly EditorWorkspaceDocSummary[],
): string[] {
  if (!editor || editor.isDestroyed) return [];
  const ids = new Set<string>();

  editor.state.doc.descendants((node) => {
    if (node.type.name === "inkadeDocMention") {
      const id = String(node.attrs?.id ?? "").trim();
      if (id) ids.add(id);
      return;
    }

    if (node.type.name === "inkadeWikilink" && workspaceDocs && workspaceDocs.length > 0) {
      const rawTarget = String(node.attrs?.target ?? "");
      const cleanTarget = (
        parseWikilinkInner(rawTarget)?.target ??
        rawTarget.split("|")[0]?.split("#")[0]?.trim() ??
        ""
      ).toLowerCase();
      if (!cleanTarget) return;
      const matched = workspaceDocs.find(
        (doc) =>
          doc.id.toLowerCase() === cleanTarget ||
          doc.slug.toLowerCase() === cleanTarget ||
          resolveDocumentDisplayTitle(doc, "").toLowerCase() === cleanTarget,
      );
      if (matched) ids.add(matched.id);
    }
  });

  return [...ids];
}
