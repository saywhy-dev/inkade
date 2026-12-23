"use client";

import { asDocumentId, formatRelativeTime, resolveDocumentDisplayTitle, DOCUMENT_KINDS } from "@inkade/core/pure";
import { formatDocumentWikilinkTarget } from "@inkade/core/editor-lite";
import type {
  DocumentId,
  DocumentKind,
  DocumentStatus,
  Space,
} from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  DocumentKindIcon,
  PreviewCard,
  PreviewCardPopup,
  PreviewCardTrigger,
  SpaceIcon,
  TagPill,
} from "@inkade/ui";
import { ExternalLinkIcon, SidebarRightIcon } from "@inkade/ui/icons";
import {
  type Editor,
  mergeAttributes,
  Node,
  NodeViewWrapper,
  type ReactNodeViewProps,
} from "@tiptap/react";
import type React from "react";
import { useMemo, useState } from "react";
import { createAtomNodeViewRenderer } from "../core/extensions/atom-node-view-helpers.ts";
import { formatDocumentKindLabel } from "../core/document-kind-labels.ts";
import {
  useEditorSurface,
  type EditorWorkspaceDocSummary,
} from "../core/editor-surface-context.tsx";
import { findWorkspaceDocByTarget } from "../core/editor-formatters.ts";
import { parseWikilinkInner } from "../markdown/syntax.ts";
import { InkadeInlineMarkdown } from "../render/InkadeInlineMarkdown.tsx";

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

const DOC_STATUS_BADGE_MAP: Readonly<
  Record<
    DocumentStatus,
    {
      readonly key: "document.statusDraft" | "document.statusActive" | "document.statusEvergreen" | "document.statusArchived";
      readonly variant: "outline" | "info" | "success" | "secondary";
    }
  >
> = {
  draft: { key: "document.statusDraft", variant: "outline" },
  active: { key: "document.statusActive", variant: "info" },
  evergreen: { key: "document.statusEvergreen", variant: "success" },
  archived: { key: "document.statusArchived", variant: "secondary" },
} as const;

function readHoverPeekAllowed(): boolean {
  return typeof document === "undefined" || document.documentElement?.dataset?.hoverPeek !== "false";
}

function readDocHoverMeta(doc: object): {
  readonly icon: string | null;
  readonly docStatus: DocumentStatus | null;
} {
  const record: Readonly<Record<string, unknown>> = { ...doc };
  const icon = typeof record.icon === "string" && record.icon.trim() ? record.icon.trim() : null;
  const rawStatus = record.docStatus;
  const docStatus =
    rawStatus === "draft" || rawStatus === "active" || rawStatus === "evergreen" || rawStatus === "archived"
      ? rawStatus
      : null;
  return { icon, docStatus };
}

function normalizeDocKind(raw: unknown): DocumentKind {
  if (raw === "outline" || raw === "clip") return raw;
  return DOCUMENT_KINDS.byKey.Article;
}

function readStringAttr(
  attrs: Readonly<Record<string, unknown>> | null | undefined,
  key: string,
): string {
  const value = attrs?.[key];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function DocMentionHoverPreviewBody({
  matchedDoc,
  matchedSpace,
  displayTitle,
  id,
  wikilinkTarget,
  onOpenWikilink,
  onOpenDocument,
  onClose,
}: {
  readonly matchedDoc: EditorWorkspaceDocSummary | { readonly id: string; readonly kind: DocumentKind; readonly title: string; readonly slug: string; readonly spaceId?: string | undefined };
  readonly matchedSpace?: Pick<Space, "id" | "name" | "color" | "icon"> | undefined;
  readonly displayTitle: string;
  readonly id: string;
  readonly wikilinkTarget: string;
  readonly onOpenWikilink?: ((target: string, event?: React.MouseEvent) => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { icon, docStatus } = readDocHoverMeta(matchedDoc);
  const statusMeta = docStatus ? DOC_STATUS_BADGE_MAP[docStatus] : null;
  const rawExcerpt = "excerpt" in matchedDoc && typeof matchedDoc.excerpt === "string" ? matchedDoc.excerpt.trim() : "";
  const normalizedTitle = displayTitle.trim().replace(/\s+/g, " ").toLowerCase();
  const normalizedExcerpt = rawExcerpt.replace(/^#+\s+/, "").trim().replace(/\s+/g, " ").toLowerCase();
  const distinctExcerpt = rawExcerpt.length > 0 && normalizedExcerpt !== normalizedTitle ? rawExcerpt : "";
  const matchedTags = "tags" in matchedDoc ? matchedDoc.tags : undefined;
  const updatedLabel =
    "updatedAt" in matchedDoc && typeof matchedDoc.updatedAt === "string"
      ? formatRelativeTime(matchedDoc.updatedAt, { locale, maxRelativeDays: 30 })
      : "";

  return (
    <div className="flex w-full min-w-0 flex-col gap-2" data-slot="doc-hover-preview">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Badge className="shrink-0" size="sm" variant="secondary">
            <DocumentKindIcon kind={matchedDoc.kind} size="xs" />
            <span>{formatDocumentKindLabel(matchedDoc.kind, t)}</span>
          </Badge>
          {statusMeta && <Badge className="shrink-0" size="sm" variant={statusMeta.variant}>{t(statusMeta.key)}</Badge>}
          {matchedSpace && (
            <span className="inline-flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
              <SpaceIcon color={matchedSpace.color} icon={matchedSpace.icon} size="xs" />
              <span className="truncate">{matchedSpace.name}</span>
            </span>
          )}
        </div>
        {updatedLabel && <span className="shrink-0 text-[10.5px] text-muted-foreground tabular-nums">{updatedLabel}</span>}
      </div>
      <p className="flex items-center gap-1.5 text-sm leading-snug font-semibold text-foreground [overflow-wrap:anywhere]">
        {icon && <span aria-hidden="true" className="shrink-0">{icon}</span>}
        <span>{displayTitle}</span>
      </p>
      {distinctExcerpt ? (
        <div className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
          <InkadeInlineMarkdown compact hideTags text={distinctExcerpt} />
        </div>
      ) : !rawExcerpt ? (
        <p className="text-xs italic text-muted-foreground">{t("outline.noExcerpt")}</p>
      ) : null}
      {matchedTags && matchedTags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {matchedTags.slice(0, 3).map((tag) => <TagPill key={tag} size="sm" tag={tag} />)}
        </div>
      )}
      {(onOpenWikilink || onOpenDocument) && (
        <div className="flex items-center justify-end gap-1 border-t border-border/45 pt-1.5">
          {onOpenWikilink && id && (
            <Button data-side-peek="true" onClick={(e) => { e.stopPropagation(); onClose(); onOpenWikilink(wikilinkTarget, e); }} size="xs" type="button" variant="ghost">
              <SidebarRightIcon className="size-3.5" />{t("document.openInSidePeek")}
            </Button>
          )}
          {onOpenDocument && id && (
            <Button onClick={(e) => { e.stopPropagation(); onClose(); onOpenDocument(asDocumentId(id)); }} size="xs" type="button" variant="ghost">
              <ExternalLinkIcon className="size-3.5" />{t("reader.openDocumentAction")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function DocMentionNodeView({ node, selected }: ReactNodeViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { onOpenDocument, onOpenWikilink, spaces, workspaceDocs } = useEditorSurface();
  const [previewOpen, setPreviewOpen] = useState(false);
  const id = readStringAttr(node.attrs, "id");
  const kind = normalizeDocKind(node.attrs?.kind);
  const title = readStringAttr(node.attrs, "title");
  const slug = readStringAttr(node.attrs, "slug");
  const spaceId = readStringAttr(node.attrs, "spaceId");

  const matchedDoc = useMemo(
    () => workspaceDocs.find((d) => d.id === id) ?? { id, kind, title, slug, spaceId: spaceId || undefined },
    [id, kind, slug, spaceId, title, workspaceDocs],
  );
  const matchedSpace = useMemo(
    () => (matchedDoc.spaceId ? spaces.find((s) => s.id === matchedDoc.spaceId) : undefined),
    [matchedDoc.spaceId, spaces],
  );
  const displayTitle = resolveDocumentDisplayTitle(matchedDoc, t("common.untitled"));
  const wikilinkTarget = formatDocumentWikilinkTarget(matchedDoc);

  return (
    <NodeViewWrapper as="span" className="inline" contentEditable={false} data-doc-id={id} data-type="inkade-doc-mention">
      <PreviewCard onOpenChange={(nextOpen) => { if (!nextOpen || readHoverPeekAllowed()) setPreviewOpen(nextOpen); }} open={previewOpen}>
        <PreviewCardTrigger
          delay={250}
          render={
            <button
              className={cn(
                "mx-0.5 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm bg-brand-subtle/80 px-1.5 py-[1px] align-baseline text-[0.92em] font-medium text-brand-subtle-foreground transition-colors hover:bg-brand-subtle",
                selected && "outline-1 outline-primary/60",
              )}
              onClick={(e) => {
                if (!id) return;
                e.preventDefault();
                e.stopPropagation();
                if ((e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) && onOpenWikilink) onOpenWikilink(wikilinkTarget, e);
                else onOpenDocument?.(asDocumentId(id));
              }}
              onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
              type="button"
            />
          }
        >
          <DocumentKindIcon className="shrink-0" kind={matchedDoc.kind} size="xs" />
          <span className="max-w-52 truncate">{displayTitle}</span>
        </PreviewCardTrigger>
        <PreviewCardPopup align="start" className="not-typeset w-80 flex-col gap-2.5 p-3.5">
          <DocMentionHoverPreviewBody
            displayTitle={displayTitle}
            id={id}
            matchedDoc={matchedDoc}
            matchedSpace={matchedSpace}
            onClose={() => setPreviewOpen(false)}
            onOpenDocument={onOpenDocument}
            onOpenWikilink={onOpenWikilink}
            wikilinkTarget={wikilinkTarget}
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
      kind: { default: DOCUMENT_KINDS.byKey.Article satisfies DocumentKind },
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
    const title = readStringAttr(HTMLAttributes, "title");
    const slug = readStringAttr(HTMLAttributes, "slug");
    const label = resolveDocumentDisplayTitle({ title, excerpt: "" }, slug || "Untitled");
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-type": "inkade-doc-mention",
        "data-doc-id": readStringAttr(HTMLAttributes, "id"),
        "data-doc-kind": normalizeDocKind(HTMLAttributes.kind),
        "data-doc-title": title,
        "data-doc-slug": slug,
        "data-space-id": readStringAttr(HTMLAttributes, "spaceId"),
      }),
      `@${label}`,
    ];
  },

  renderText({ node }) {
    const title = readStringAttr(node.attrs, "title");
    const slug = readStringAttr(node.attrs, "slug");
    const label = resolveDocumentDisplayTitle({ title, excerpt: "" }, slug || "Untitled");
    return `@${label}`;
  },

  renderMarkdown(node) {
    const title = readStringAttr(node.attrs, "title");
    const slug = readStringAttr(node.attrs, "slug");
    return formatDocumentWikilinkTarget({ title, slug });
  },

  addNodeView() {
    return createAtomNodeViewRenderer(DocMentionNodeView);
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
      const id = readStringAttr(node.attrs, "id").trim();
      if (id) ids.add(id);
      return;
    }

    if (node.type.name === "inkadeWikilink" && workspaceDocs && workspaceDocs.length > 0) {
      const rawTarget = readStringAttr(node.attrs, "target");
      const cleanTarget =
        parseWikilinkInner(rawTarget)?.target ??
        rawTarget.split("|")[0]?.split("#")[0]?.trim() ??
        "";
      if (!cleanTarget) return;
      const matched = findWorkspaceDocByTarget(workspaceDocs, cleanTarget, (doc) =>
        resolveDocumentDisplayTitle(doc, ""),
      );
      if (matched) ids.add(matched.id);
    }
  });

  return [...ids];
}
