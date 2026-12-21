import type {
  AdeThreadBinding,
  EntityCommentId,
  EntityCommentRecord,
  ReaderTypographyPrefs,
} from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { readBindingQuote } from "../../core/ade-status.ts";
import { readCommentMarkId, type MarginaliaAnchorPosition } from "../../core/MarginaliaOverlay.tsx";
import { scrollElementWithinScrollParent, unwrapInkadeMarks } from "./reader-dom-helpers.ts";
import { syncReaderDomHighlights } from "./reader-utils.ts";
import { COMMENT_ANCHOR_KINDS, CORE_ENTITY_TYPES } from "@inkade/core/pure";

interface HighlightSyncSnapshot {
  readonly container: HTMLElement | null;
  readonly structureKey: string;
  readonly colorKey: string;
}

function buildHighlightSpec(
  renderedMarkdown: string,
  comments: readonly EntityCommentRecord[],
  bindings: readonly AdeThreadBinding[],
): {
  readonly structureKey: string;
  readonly colorKey: string;
  readonly colorsByKey: ReadonlyMap<string, string>;
} {
  const structureParts: string[] = [renderedMarkdown];
  const colorParts: string[] = [];
  const colorsByKey = new Map<string, string>();
  for (const comment of comments) {
    if (
      comment.deletedAt !== null ||
      comment.parentId !== null ||
      comment.targetType !== CORE_ENTITY_TYPES.byKey.Document ||
      comment.anchorKind !== COMMENT_ANCHOR_KINDS.byKey.TextQuote
    ) {
      continue;
    }
    const quote = comment.anchor?.quote?.trim();
    if (!quote) continue;
    structureParts.push(
      `c\0${comment.id}\0${quote}\0${comment.anchor?.prefixContext ?? ""}\0${comment.anchor?.suffixContext ?? ""}`,
    );
    colorParts.push(`c:${comment.id}=${comment.color}`);
    colorsByKey.set(`comment:${comment.id}`, comment.color);
  }
  for (const binding of bindings) {
    const quote = readBindingQuote(binding);
    if (!quote) continue;
    structureParts.push(`b\0${binding.id}\0${quote}`);
    colorParts.push(`b:${binding.id}=blue`);
    colorsByKey.set(`binding:${binding.id}`, "blue");
  }
  return {
    structureKey: structureParts.join("\x1f"),
    colorKey: colorParts.join("\x1f"),
    colorsByKey,
  };
}

function updateMarkColorsAndMeasure(
  container: HTMLElement,
  colorsByKey: ReadonlyMap<string, string>,
  shouldUpdateColors: boolean,
): MarginaliaAnchorPosition[] {
  const containerRect = container.getBoundingClientRect();
  const nextPositions: MarginaliaAnchorPosition[] = [];
  const seenKeys = new Set<string>();
  for (const mark of container.querySelectorAll<HTMLElement>(
    "mark[data-comment-id], mark[data-highlight-id], mark[data-binding-id]",
  )) {
    const commentId =
      mark.getAttribute("data-comment-id") ?? mark.getAttribute("data-highlight-id");
    const bindId = mark.getAttribute("data-binding-id");
    const kind: "comment" | "binding" | null = commentId ? "comment" : bindId ? "binding" : null;
    const id = commentId ?? bindId;
    if (!kind || !id) continue;
    const key = `${kind}:${id}`;
    if (shouldUpdateColors) {
      const nextColor = colorsByKey.get(key);
      if (nextColor && mark.getAttribute("data-color") !== nextColor) {
        mark.setAttribute("data-color", nextColor);
      }
    }
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    nextPositions.push({
      kind,
      id,
      top: Math.max(0, mark.getBoundingClientRect().top - containerRect.top),
    });
  }
  return nextPositions;
}

export interface UseHighlightDomSyncOptions {
  readonly proseRef: React.RefObject<HTMLDivElement | null>;
  readonly comments: readonly EntityCommentRecord[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly renderedMarkdown: string;
  readonly prefs: ReaderTypographyPrefs;
  readonly hoveredCommentId?: EntityCommentId | null | undefined;
}

export function useHighlightDomSync({
  proseRef,
  comments,
  bindings,
  renderedMarkdown,
  prefs,
  hoveredCommentId: controlledHoveredCommentId,
}: UseHighlightDomSyncOptions) {
  const [anchorPositions, setAnchorPositions] = useState<readonly MarginaliaAnchorPosition[]>([]);
  const [activeCommentId, setActiveCommentId] = useState<EntityCommentId | null>(null);
  const [hoveredCommentId, setHoveredCommentId] = useState<EntityCommentId | null>(null);
  const effectiveHoveredCommentId =
    controlledHoveredCommentId !== undefined ? controlledHoveredCommentId : hoveredCommentId;
  const lastSyncRef = useRef<HighlightSyncSnapshot>({
    container: null,
    structureKey: "",
    colorKey: "",
  });

  useLayoutEffect(() => {
    const container = proseRef.current;
    if (!container) return;

    const spec = buildHighlightSpec(renderedMarkdown, comments, bindings);
    const prevSync = lastSyncRef.current;
    const sameStructure =
      prevSync.container === container && prevSync.structureKey === spec.structureKey;
    const nextPositions = sameStructure
      ? updateMarkColorsAndMeasure(container, spec.colorsByKey, prevSync.colorKey !== spec.colorKey)
      : syncReaderDomHighlights(container, comments, bindings);

    lastSyncRef.current = {
      container,
      structureKey: spec.structureKey,
      colorKey: spec.colorKey,
    };

    setAnchorPositions((prev) => {
      if (
        prev.length === nextPositions.length &&
        prev.every(
          (p, i) =>
            p.kind === nextPositions[i]?.kind &&
            p.id === nextPositions[i]?.id &&
            Math.abs(p.top - (nextPositions[i]?.top ?? 0)) < 1,
        )
      ) {
        return prev;
      }
      return nextPositions;
    });
  }, [
    comments,
    bindings,
    renderedMarkdown,
    prefs.fontFamily,
    prefs.fontSize,
    prefs.measure,
    prefs.paper,
    proseRef,
  ]);

  useLayoutEffect(() => {
    const initialContainer = proseRef.current;
    return () => {
      const container = lastSyncRef.current.container ?? initialContainer;
      if (container) {
        unwrapInkadeMarks(container);
      }
      lastSyncRef.current = { container: null, structureKey: "", colorKey: "" };
    };
  }, [proseRef]);

  useEffect(() => {
    const container = proseRef.current;
    if (!container) return;
    const focusedId = effectiveHoveredCommentId ?? activeCommentId;
    for (const mark of container.querySelectorAll<HTMLElement>(
      "mark[data-comment-id], mark[data-highlight-id]",
    )) {
      const commentId = readCommentMarkId(mark);
      if (!commentId) continue;
      if (focusedId === commentId) {
        mark.setAttribute("data-active", "true");
        mark.removeAttribute("data-dimmed");
      } else if (focusedId) {
        mark.removeAttribute("data-active");
        mark.setAttribute("data-dimmed", "true");
      } else {
        mark.removeAttribute("data-active");
        mark.removeAttribute("data-dimmed");
      }
    }
  }, [activeCommentId, bindings, comments, effectiveHoveredCommentId, proseRef, renderedMarkdown]);

  const handleJumpToComment = useCallback(
    (commentId: EntityCommentId): void => {
      setActiveCommentId(commentId);
      const escaped = CSS.escape(commentId);
      const el =
        proseRef.current?.querySelector<HTMLElement>(`mark[data-comment-id="${escaped}"]`) ??
        proseRef.current?.querySelector<HTMLElement>(`mark[data-highlight-id="${escaped}"]`);
      scrollElementWithinScrollParent(el, "center");
    },
    [proseRef],
  );

  return {
    anchorPositions,
    activeCommentId,
    setActiveCommentId,
    hoveredCommentId: effectiveHoveredCommentId,
    setHoveredCommentId,
    handleJumpToComment,
  };
}
