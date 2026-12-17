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
import { useEditorSurface } from "../../core/editor-surface-context.tsx";
import { findWorkspaceDocByTarget } from "../../core/editor-formatters.ts";
import { parseWikilinkInner } from "../../markdown/syntax.ts";
import { DocumentHoverPreviewCard } from "../../render/DocumentHoverPreviewCard.tsx";

export function WikilinkNodeView({
  node,
  selected,
}: ReactNodeViewProps): React.ReactElement {
  const { onCreateMissingDoc, onOpenDocument, onOpenWikilink, spaces, workspaceDocs } =
    useEditorSurface();
  const target = String(node.attrs?.target ?? "");
  const parsed = parseWikilinkInner(target);
  const cleanTarget = parsed?.target ?? (target.split("|")[0]?.split("#")[0]?.trim() ?? target);
  const navTarget = parsed?.fullTarget ?? (target.split("|")[0]?.trim() || target);
  const displayText = parsed?.displayText ?? target;

  const matchedDoc = useMemo(
    () =>
      findWorkspaceDocByTarget(workspaceDocs, cleanTarget, (d) =>
        resolveDocumentDisplayTitle(d, ""),
      ),
    [cleanTarget, workspaceDocs],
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
                "inkade-wikilink-pill inline cursor-pointer [box-decoration-break:clone] rounded-sm px-0.5 py-[1px] leading-snug font-medium underline transition-colors",
                matchedDoc
                  ? "bg-transparent text-foreground decoration-primary/45 underline-offset-[3px] hover:bg-brand-subtle/40 hover:decoration-primary"
                  : "border-b border-dashed border-muted-foreground/55 bg-transparent text-muted-foreground no-underline hover:bg-muted/45 hover:text-foreground",
                selected && "outline-1 outline-foreground/40",
              )}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (matchedDoc) {
                  onOpenWikilink?.(navTarget, e);
                } else if (onCreateMissingDoc) {
                  onCreateMissingDoc(cleanTarget);
                } else {
                  onOpenWikilink?.(navTarget, e);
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
