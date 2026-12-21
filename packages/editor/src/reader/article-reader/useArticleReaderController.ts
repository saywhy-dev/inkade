import { asThreadBindingId, stripLeadingDuplicateTitle } from "@inkade/core/pure";
import { extractToc, stripMarkdownSpeakerNotes } from "@inkade/core/editor-lite";
import type {
  AdeThreadBinding,
  EntityCommentId,
  EntityCommentRecord,
  ReaderTypographyPrefs,
  Space,
  ThreadBindingId,
} from "@inkade/core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_TYPOGRAPHY_PREFS } from "../../core/TypographyPopover.tsx";
import type { ArticleReaderProps } from "../ArticleReader.tsx";
import { computeReadingStats, type ReaderWorkspaceDoc } from "./reader-dom-helpers.ts";
import { ARTICLE_READER_OVERLAY_OWNER_ID, buildDocsByKeyIndex } from "./reader-utils.ts";
import { useReaderInteractions } from "./use-reader-interactions.ts";

const EMPTY_WORKSPACE_DOCS: readonly ReaderWorkspaceDoc[] = [];
const EMPTY_SPACES: readonly Pick<Space, "id" | "name" | "color" | "icon">[] = [];
const EMPTY_COMMENTS: readonly EntityCommentRecord[] = [];
const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];

export function useArticleReaderController(props: ArticleReaderProps) {
  const {
    document: doc,
    toc: tocProp,
    workspaceDocs = EMPTY_WORKSPACE_DOCS,
    spaces = EMPTY_SPACES,
    comments = EMPTY_COMMENTS,
    bindings = EMPTY_BINDINGS,
    activeCommentId: controlledActiveCommentId,
    hoveredCommentId,
    enableKeyboardNav = true,
    showToc = true,
    typographyPrefs: typographyPrefsProp,
    onChangeTypographyPrefs,
    readerFont: readerFontProp,
    readerFontSize: readerFontSizeProp,
    readerMeasure: readerMeasureProp,
    commentActions,
    agentActions,
    navigationActions,
  } = props;

  const rootRef = useRef<HTMLDivElement>(null);
  const proseRef = useRef<HTMLDivElement>(null);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const [uncontrolledPrefs, setUncontrolledPrefs] = useState<ReaderTypographyPrefs>(DEFAULT_TYPOGRAPHY_PREFS);
  const prefs = typographyPrefsProp ?? uncontrolledPrefs;
  const activeFontFamily = readerFontProp ?? prefs.fontFamily;
  const activeFontSize = readerFontSizeProp ?? prefs.fontSize;
  const activeMeasure = readerMeasureProp ?? prefs.measure;

  const renderedMarkdown = useMemo(
    () => stripLeadingDuplicateTitle(stripMarkdownSpeakerNotes(doc.contentMarkdown), doc.title),
    [doc.contentMarkdown, doc.title],
  );
  const readingStats = useMemo(() => computeReadingStats(doc.contentMarkdown), [doc.contentMarkdown]);
  const toc = useMemo(() => tocProp ?? extractToc(renderedMarkdown), [tocProp, renderedMarkdown]);
  const docsByKey = useMemo(() => buildDocsByKeyIndex(workspaceDocs), [workspaceDocs]);
  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const bindingById = useMemo(
    () => new Map<ThreadBindingId, AdeThreadBinding>(bindings.map((b) => [b.id, b])),
    [bindings],
  );

  const updatePrefs = (patch: Partial<ReaderTypographyPrefs>): void => {
    const next: ReaderTypographyPrefs = {
      fontFamily: patch.fontFamily ?? activeFontFamily,
      measure: patch.measure ?? activeMeasure,
      fontSize: patch.fontSize ?? prefs.fontSize,
      paper: patch.paper ?? prefs.paper,
    };
    if (!typographyPrefsProp) setUncontrolledPrefs(next);
    onChangeTypographyPrefs?.(next);
  };

  const interactions = useReaderInteractions({
    docId: doc.id,
    docTitle: doc.title,
    contentMarkdown: doc.contentMarkdown,
    renderedMarkdown,
    toc,
    showToc,
    comments,
    bindings,
    hoveredCommentId,
    prefs,
    enableKeyboardNav,
    overlayOwnerId: props.overlayOwnerId ?? ARTICLE_READER_OVERLAY_OWNER_ID,
    rootRef,
    proseRef,
    progressBarRef,
    onCreateComment: commentActions?.onCreate,
    onAskAgent: agentActions?.onAskAgent,
    onCopyQuoteLink: navigationActions?.onCopyQuoteLink,
  });

  const onSelectionQuoteChangeRef = useRef(commentActions?.onSelectionQuoteChange);
  const onAnchorPositionsChangeRef = useRef(commentActions?.onAnchorPositionsChange);
  const bindingByIdRef = useRef(bindingById);
  const onOpenBindingRef = useRef(agentActions?.onOpenBinding);
  useLayoutEffect(() => {
    onSelectionQuoteChangeRef.current = commentActions?.onSelectionQuoteChange;
    onAnchorPositionsChangeRef.current = commentActions?.onAnchorPositionsChange;
    bindingByIdRef.current = bindingById;
    onOpenBindingRef.current = agentActions?.onOpenBinding;
  });

  const selectionQuote = interactions.overlayState?.anchor.quote ?? null;
  useEffect(() => {
    onSelectionQuoteChangeRef.current?.(selectionQuote);
  }, [selectionQuote]);

  useEffect(() => {
    onAnchorPositionsChangeRef.current?.(interactions.anchorPositions);
  }, [interactions.anchorPositions]);

  const { setActiveCommentId, handleJumpToComment } = interactions;
  const lastJumpedCommentIdRef = useRef<EntityCommentId | null | undefined>(undefined);
  useEffect(() => {
    if (controlledActiveCommentId === undefined) return;
    setActiveCommentId(controlledActiveCommentId);
    if (
      controlledActiveCommentId &&
      lastJumpedCommentIdRef.current !== controlledActiveCommentId
    ) {
      lastJumpedCommentIdRef.current = controlledActiveCommentId;
      handleJumpToComment(controlledActiveCommentId);
    } else if (!controlledActiveCommentId) {
      lastJumpedCommentIdRef.current = controlledActiveCommentId;
    }
  }, [controlledActiveCommentId, handleJumpToComment, setActiveCommentId]);

  const handleOpenBindingById = useCallback((id: string) => {
    if (!id.trim()) return;
    const found = bindingByIdRef.current.get(asThreadBindingId(id));
    if (found) onOpenBindingRef.current?.(found);
  }, []);

  return {
    rootRef,
    proseRef,
    progressBarRef,
    prefs,
    activeFontFamily,
    activeFontSize,
    activeMeasure,
    renderedMarkdown,
    readingStats,
    toc,
    docsByKey,
    spaceById,
    bindingById,
    updatePrefs,
    interactions,
    handleOpenBindingById,
  };
}
