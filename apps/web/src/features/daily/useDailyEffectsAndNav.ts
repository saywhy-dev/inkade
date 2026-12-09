import {
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type OutlineNode,
  resolveDocumentDisplayTitle,
  type TemplateId,
} from "@inkade/core";
import { findWorkspaceDocByTarget } from "@inkade/editor/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useCallback, useEffect, useRef } from "react";
import { useEventListener } from "usehooks-ts";
import { shiftDailyDate } from "../shell/dates.ts";
import type { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { hasActiveOverlayInDom, isEditableEventTarget, isImeEvent } from "../../lib/shortcuts.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { hasAppliedDailyTemplate } from "./daily-storage.ts";
import type { DailyViewMode } from "./types.ts";

export function useDailyKeyboardShortcuts(params: {
  readonly activeDate: string;
  readonly goDate: (targetDate: string) => void;
  readonly setFocusRailOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
  readonly setViewMode: (updater: DailyViewMode | ((prev: DailyViewMode) => DailyViewMode)) => void;
}) {
  useEventListener("keydown", (event: KeyboardEvent) => {
    if (event.defaultPrevented || hasActiveOverlayInDom() || isImeEvent(event)) return;
    // Editable targets come first: browsers define no default action for Mod+B inside an input, so
    // a "bold" habit while typing would otherwise flip (and persist) the whole Daily view mode.
    if (isEditableEventTarget(event.target)) return;
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") {
      event.preventDefault();
      params.setFocusRailOpen((prev) => !prev);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
      if (event.key.toLowerCase() === "b") {
        event.preventDefault();
        params.setViewMode((prev) => (prev === "kanban" ? "outline" : "kanban"));
      }
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "[") {
      event.preventDefault();
      params.goDate(shiftDailyDate(params.activeDate, -1));
    } else if (event.key === "]") {
      event.preventDefault();
      params.goDate(shiftDailyDate(params.activeDate, 1));
    }
  });
}

export function useDailyEffectsAndNav(params: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly navigation: ReturnType<typeof useAppNavigation>;
  readonly activeDate: string;
  readonly dailyDoc: DocumentRecord | null;
  readonly dailyCreated: boolean;
  readonly activeNodes: readonly OutlineNode[];
  readonly defaultDailyTemplateId: TemplateId | null;
  readonly applyTemplateMutate: (templateId: TemplateId) => void;
  readonly allDocs: readonly DocumentSummary[];
  readonly streamMode: boolean;
  readonly availableStreamDatesLength: number;
  readonly setStreamCount: React.Dispatch<React.SetStateAction<number>>;
  readonly setFocusRailOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
  readonly setViewMode: (updater: DailyViewMode | ((prev: DailyViewMode) => DailyViewMode)) => void;
  readonly streamSentinelRef: React.RefObject<HTMLDivElement | null>;
  readonly serendipitySectionRef: React.RefObject<HTMLDivElement | null>;
}) {
  const {
    t, navigation, activeDate, dailyDoc, dailyCreated, activeNodes, defaultDailyTemplateId, applyTemplateMutate,
    allDocs, streamMode, availableStreamDatesLength, setStreamCount, setFocusRailOpen, setViewMode,
    streamSentinelRef, serendipitySectionRef,
  } = params;

  const autoAppliedDocsRef = useRef<Set<DocumentId>>(new Set());
  const dailySerendipitySeq = useWorkspaceShellStore((s) => s.dailySerendipitySeq);
  const lastSerendipitySeqRef = useRef(useWorkspaceShellStore.getState().dailySerendipitySeq);

  useEffect(() => {
    if (!dailyCreated || !dailyDoc || !defaultDailyTemplateId || activeNodes.length > 0) return;
    if (autoAppliedDocsRef.current.has(dailyDoc.id)) return;
    if (hasAppliedDailyTemplate(dailyDoc.id)) return;
    autoAppliedDocsRef.current.add(dailyDoc.id);
    applyTemplateMutate(defaultDailyTemplateId);
  }, [activeNodes.length, applyTemplateMutate, dailyDoc, dailyCreated, defaultDailyTemplateId]);

  const goDate = useCallback((targetDate: string): void => navigation.openDaily(targetDate), [navigation]);
  useDailyKeyboardShortcuts({ activeDate, goDate, setFocusRailOpen, setViewMode });

  useEffect(() => {
    if (!streamMode || typeof IntersectionObserver === "undefined") return;
    const sentinel = streamSentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setStreamCount((prev) => (prev < availableStreamDatesLength ? prev + 3 : prev));
      },
      { rootMargin: "160px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [availableStreamDatesLength, setStreamCount, streamMode, streamSentinelRef]);

  useEffect(() => {
    if (dailySerendipitySeq === lastSerendipitySeqRef.current) return;
    lastSerendipitySeqRef.current = dailySerendipitySeq;
    setFocusRailOpen(true);
    let timeoutId: number | null = null;
    const rafId = window.requestAnimationFrame(() => {
      timeoutId = window.setTimeout(
        () => serendipitySectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }),
        60,
      );
    });
    return () => {
      window.cancelAnimationFrame(rafId);
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    };
  }, [dailySerendipitySeq, serendipitySectionRef, setFocusRailOpen]);

  const handleOpenDocument = useCallback(
    (docIdOrSlug: string): void => {
      const matched = findWorkspaceDocByTarget(allDocs, docIdOrSlug, (doc) =>
        resolveDocumentDisplayTitle(doc),
      );
      if (matched) navigation.openDocument(matched.id);
      else inkadeNotifier.error(t("daily.docNotFound", { target: docIdOrSlug }));
    },
    [allDocs, navigation, t],
  );

  const handleClickTag = useCallback((tag: string): void => navigation.openLibrary({ tag }), [navigation]);
  return { goDate, handleOpenDocument, handleClickTag };
}
