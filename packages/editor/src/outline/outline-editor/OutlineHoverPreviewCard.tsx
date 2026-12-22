"use client";

import { asOutlineNodeId, TRIGGER_KINDS } from "@inkade/core/pure";
import type { OutlineNode, OutlineNodeId, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { RepeatIcon } from "@inkade/ui/icons";
import type React from "react";
import { EditorPopoverSurface } from "@inkade/ui";
import { lookupDocByKey } from "../../reader/article-reader/reader-utils.ts";
import type { TagColorResolver } from "../../core/editor-surface-context.tsx";
import { DocumentHoverPreviewCard } from "../../render/DocumentHoverPreviewCard.tsx";
import type { HoverPreviewState, ProseMirrorWorkspaceDocSummary } from "./types.ts";

export interface OutlineHoverPreviewCardProps {
  readonly hoverPreview: HoverPreviewState;
  readonly floatingRef: React.RefObject<HTMLDivElement | null>;
  readonly coords: { readonly x: number; readonly y: number } | null;
  readonly docsByKey: ReadonlyMap<string, ProseMirrorWorkspaceDocSummary>;
  readonly spaces?: readonly Pick<Space, "id" | "name" | "color" | "icon">[] | undefined;
  readonly resolveTagColor?: TagColorResolver | undefined;
  readonly activeById: ReadonlyMap<OutlineNodeId, OutlineNode>;
}

function WikilinkHoverBody({
  target,
  docsByKey,
  spaces,
  resolveTagColor,
}: {
  readonly target: string;
  readonly docsByKey: ReadonlyMap<string, ProseMirrorWorkspaceDocSummary>;
  readonly spaces: readonly Pick<Space, "id" | "name" | "color" | "icon">[];
  readonly resolveTagColor?: TagColorResolver | undefined;
}): React.ReactElement {
  const doc = lookupDocByKey(docsByKey, target);
  if (!doc) {
    return <DocumentHoverPreviewCard missingTargetTitle={target} />;
  }
  const matchedSpace = doc.spaceId ? spaces.find((s) => s.id === doc.spaceId) : undefined;
  return (
    <DocumentHoverPreviewCard
      doc={doc}
      resolveTagColor={resolveTagColor}
      space={matchedSpace}
    />
  );
}

function BlockRefHoverBody({
  target,
  activeById,
}: {
  readonly target: string;
  readonly activeById: ReadonlyMap<OutlineNodeId, OutlineNode>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const refNode = target ? activeById.get(asOutlineNodeId(target)) : undefined;
  if (!refNode) {
    return <p className="text-xs text-muted-foreground">{t("outline.mirrorPreviewEmpty")}</p>;
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <RepeatIcon className="size-3 text-teal-600 dark:text-teal-400" />
        <span className="font-mono">{refNode.id}</span>
      </div>
      <p className="text-xs leading-relaxed text-foreground">
        {refNode.contentText || refNode.contentMarkdown}
      </p>
      {refNode.noteMarkdown && (
        <p className="text-[11px] text-muted-foreground">{refNode.noteMarkdown}</p>
      )}
    </div>
  );
}

export function OutlineHoverPreviewCard({
  hoverPreview,
  floatingRef,
  coords,
  docsByKey,
  spaces = [],
  resolveTagColor,
  activeById,
}: OutlineHoverPreviewCardProps): React.ReactElement {
  return (
    <EditorPopoverSurface
      className="pointer-events-none fixed w-80 p-3 pb-2.5"
      density="panel"
      style={
        coords
          ? { left: `${coords.x}px`, top: `${coords.y}px`, visibility: "visible" }
          : { left: "-9999px", top: "-9999px", visibility: "hidden" }
      }
      surfaceRef={floatingRef}
    >
      {hoverPreview.kind === TRIGGER_KINDS.byKey.Wikilink ? (
        <WikilinkHoverBody
          docsByKey={docsByKey}
          resolveTagColor={resolveTagColor}
          spaces={spaces}
          target={hoverPreview.target}
        />
      ) : (
        <BlockRefHoverBody activeById={activeById} target={hoverPreview.target} />
      )}
    </EditorPopoverSurface>
  );
}
