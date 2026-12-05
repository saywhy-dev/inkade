"use client";

import { asDocumentId, resolveDocumentDisplayTitle } from "@inkade/core";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import type React from "react";
import { useMemo } from "react";
import {
  cn,
  PreviewCard,
  PreviewCardPopup,
  PreviewCardTrigger,
} from "@inkade/ui";
import { parseWikilinkInner } from "../../markdown/syntax.ts";
import { DocumentHoverPreviewCard } from "../../render/DocumentHoverPreviewCard.tsx";
import { useEditorSurface } from "../context.tsx";

export function WikilinkNodeView({
  node,
  selected,
}: ReactNodeViewProps): React.ReactElement {
  const { onCreateMissingDoc, onOpenDocument, onOpenWikilink, spaces, workspaceDocs } =
    useEditorSurface();
  const target = String(node.attrs?.target ?? "");
  const parsed = parseWikilinkInner(target);
  const cleanTarget = parsed?.target ?? (target.split("|")[0]?.split("#")[0]?.trim() ?? target);
  const displayText = parsed?.displayText ?? target;
  const normalized = cleanTarget.toLowerCase();

  const matchedDoc = useMemo(
    () =>
      workspaceDocs.find(
        (d) =>
          d.id.toLowerCase() === normalized ||
          d.slug.toLowerCase() === normalized ||
          resolveDocumentDisplayTitle(d, "").toLowerCase() === normalized,
      ),
    [normalized, workspaceDocs],
  );

  const matchedSpace = useMemo(
    () => (matchedDoc?.spaceId ? spaces.find((s) => s.id === matchedDoc.spaceId) : undefined),
    [matchedDoc?.spaceId, spaces],
  );

  return (
    <NodeViewWrapper
      as="span"
      className="inline"
      contentEditable={false}
      data-target={target}
      data-type="inkade-wikilink"
    >
      <PreviewCard>
        <PreviewCardTrigger
          delay={200}
          render={
            <button
              className={cn(
                "inkade-wikilink-pill inline cursor-pointer [box-decoration-break:clone] rounded-sm px-1 py-[1px] leading-snug font-medium underline underline-offset-2 transition-colors",
                matchedDoc
                  ? "bg-brand-subtle/75 text-brand-subtle-foreground decoration-primary/40 hover:bg-brand-subtle"
                  : "border-b border-dashed border-muted-foreground/60 bg-muted/60 text-muted-foreground no-underline hover:bg-muted",
                selected && "outline-1 outline-foreground/40",
              )}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (matchedDoc) {
                  onOpenWikilink?.(target, e);
                } else if (onCreateMissingDoc) {
                  onCreateMissingDoc(cleanTarget);
                } else {
                  onOpenWikilink?.(target, e);
                }
              }}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              type="button"
            />
          }
        >
          {displayText}
        </PreviewCardTrigger>
        <PreviewCardPopup align="start" className="not-typeset w-76">
          <DocumentHoverPreviewCard
            compact
            doc={matchedDoc}
            missingTargetTitle={cleanTarget}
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
