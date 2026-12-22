"use client";

import { asDocumentId, resolveDocumentDisplayTitle } from "@inkade/core/pure";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import type React from "react";
import { useMemo, useState } from "react";
import {
  cn,
  PreviewCard,
  PreviewCardTrigger,
} from "@inkade/ui";
import { useEditorSurface } from "../../core/editor-surface-context.tsx";
import { findWorkspaceDocByTarget } from "../../core/editor-formatters.ts";
import { parseWikilinkInner } from "../../markdown/syntax.ts";
import { DocumentHoverPreviewPopup } from "../../render/DocumentHoverPreviewCard.tsx";

export function WikilinkNodeView({
  node,
  selected,
}: ReactNodeViewProps): React.ReactElement {
  const {
    onCreateMissingDoc,
    onOpenDocument,
    onOpenWikilink,
    onSidePeekDocument,
    resolveTagColor,
    spaces,
    workspaceDocs,
  } = useEditorSurface();
  const [open, setOpen] = useState(false);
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

  const handleOpenChange = (nextOpen: boolean): void => {
    if (nextOpen && typeof document !== "undefined" && document.documentElement?.dataset?.hoverPeek === "false") {
      return;
    }
    setOpen(nextOpen);
  };

  const onOpenPreviewDoc = onOpenWikilink
    ? (_docId: string, e?: React.MouseEvent) => onOpenWikilink(navTarget, e)
    : onOpenDocument
      ? (docId: string) => onOpenDocument(asDocumentId(docId))
      : undefined;

  const onSidePeek = matchedDoc
    ? onSidePeekDocument
      ? (e?: React.MouseEvent) => {
          e?.stopPropagation();
          setOpen(false);
          onSidePeekDocument(matchedDoc.id);
        }
      : onOpenWikilink
        ? (e?: React.MouseEvent) => {
            e?.stopPropagation();
            setOpen(false);
            onOpenWikilink(navTarget, e);
          }
        : undefined
    : undefined;

  return (
    <NodeViewWrapper
      as="span"
      className="inline"
      contentEditable={false}
      data-target={target}
      data-type="inkade-wikilink"
    >
      <PreviewCard onOpenChange={handleOpenChange} open={open}>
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
        <DocumentHoverPreviewPopup
          doc={matchedDoc}
          missingTargetTitle={cleanTarget}
          onCreateMissingDoc={onCreateMissingDoc}
          onOpenDocument={onOpenPreviewDoc}
          onSidePeek={onSidePeek}
          resolveTagColor={resolveTagColor}
          space={matchedSpace}
        />
      </PreviewCard>
    </NodeViewWrapper>
  );
}
