import {
  asThreadBindingId,
  extractToc,
  stripLeadingDuplicateTitle,
  stripMarkdownSpeakerNotes,
  type AdeThreadBinding,
  type DocumentHighlight,
  type HighlightId,
  type ReaderTypographyPrefs,
  type Space,
  type ThreadBindingId,
} from "@inkade/core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_TYPOGRAPHY_PREFS } from "../../core/TypographyPopover.tsx";
import type { ArticleReaderProps } from "../ArticleReader.tsx";
import { computeReadingStats, type ReaderWorkspaceDoc } from "./reader-dom-helpers.ts";
import { buildDocsByKeyIndex } from "./reader-utils.ts";
import { useReaderInteractions } from "./use-reader-interactions.ts";

const EMPTY_WORKSPACE_DOCS: readonly ReaderWorkspaceDoc[] = [];
const EMPTY_SPACES: readonly Pick<Space, "id" | "name" | "color" | "icon">[] = [];
const EMPTY_HIGHLIGHTS: readonly DocumentHighlight[] = [];
const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];

export function useArticleReaderController(props: ArticleReaderProps) {
  const {
    document: doc,
    toc: tocProp,
    workspaceDocs = EMPTY_WORKSPACE_DOCS,
    spaces = EMPTY_SPACES,
    highlights = EMPTY_HIGHLIGHTS,
    bindings = EMPTY_BINDINGS,
    activeHighlightId: controlledActiveHighlightId,
    hoveredHighlightId,
    enableKeyboardNav = true,
    showToc = true,
    typographyPrefs: typographyPrefsProp,
    onChangeTypographyPrefs,
    readerFont: readerFontProp,
    readerFontSize: readerFontSizeProp,
    readerMeasure: readerMeasureProp,
    highlightActions,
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
    highlights,
    bindings,
    hoveredHighlightId,
    prefs,
    enableKeyboardNav,
    rootRef,
    proseRef,
    progressBarRef,
    onCreateHighlight: highlightActions?.onCreate,
    onAskAgent: agentActions?.onAskAgent,
    onCopyQuoteLink: navigationActions?.onCopyQuoteLink,
  });

  const onSelectionQuoteChangeRef = useRef(highlightActions?.onSelectionQuoteChange);
  const onAnchorPositionsChangeRef = useRef(highlightActions?.onAnchorPositionsChange);
  const bindingByIdRef = useRef(bindingById);
  const onOpenBindingRef = useRef(agentActions?.onOpenBinding);
  useLayoutEffect(() => {
    onSelectionQuoteChangeRef.current = highlightActions?.onSelectionQuoteChange;
    onAnchorPositionsChangeRef.current = highlightActions?.onAnchorPositionsChange;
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

  const { setActiveHighlightId, handleJumpToHighlight } = interactions;
  const lastJumpedHighlightIdRef = useRef<HighlightId | null | undefined>(undefined);
  useEffect(() => {
    if (controlledActiveHighlightId === undefined) return;
    setActiveHighlightId(controlledActiveHighlightId);
    if (
      controlledActiveHighlightId &&
      lastJumpedHighlightIdRef.current !== controlledActiveHighlightId
    ) {
      lastJumpedHighlightIdRef.current = controlledActiveHighlightId;
      handleJumpToHighlight(controlledActiveHighlightId);
    } else if (!controlledActiveHighlightId) {
      lastJumpedHighlightIdRef.current = controlledActiveHighlightId;
    }
  }, [controlledActiveHighlightId, handleJumpToHighlight, setActiveHighlightId]);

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
