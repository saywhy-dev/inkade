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
import { useCallback, useEffect, useRef } from "react";
import { useEventListener } from "usehooks-ts";
import { shiftDailyDate } from "../shell/dates.ts";
import type { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  hasActiveOverlayInDom,
  isEditableEventTarget,
  isHotkeyRecorderActive,
  isImeEvent,
  isSuppressedBySequencePrefix,
} from "../../lib/shortcuts.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { hasAppliedDailyTemplate } from "./daily-storage.ts";
import type { DailyViewMode } from "./types.ts";

export function useDailyKeyboardShortcuts(params: {
  readonly activeDate: string;
  readonly goDate: (targetDate: string) => void;
  readonly setFocusRailOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
}) {
  useEventListener("keydown", (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      hasActiveOverlayInDom() ||
      isImeEvent(event) ||
      isHotkeyRecorderActive() ||
      isSuppressedBySequencePrefix(event)
    ) {
      return;
    }
    // Editable targets come first: browsers define no default action for Mod+B inside an input, so
    // a "bold" habit while typing would otherwise toggle the whole Daily focus rail.
    if (isEditableEventTarget(event.target)) return;
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") {
      event.preventDefault();
      params.setFocusRailOpen((prev) => !prev);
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
  readonly isReadOnly: boolean;
  readonly activeDate: string;
  readonly dailyDoc: DocumentRecord | null;
  readonly dailyCreated: boolean;
  readonly activeNodes: readonly OutlineNode[];
  readonly defaultDailyTemplateId: TemplateId | null;
  readonly applyTemplateMutate: (templateId: TemplateId) => void;
  readonly allDocs: readonly DocumentSummary[];
  readonly setFocusRailOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
  readonly serendipitySectionRef: React.RefObject<HTMLDivElement | null>;
  readonly urlView?: DailyViewMode | undefined;
}) {
  const {
    t, navigation, isReadOnly, activeDate, dailyDoc, dailyCreated, activeNodes, defaultDailyTemplateId, applyTemplateMutate,
    allDocs, setFocusRailOpen, serendipitySectionRef, urlView,
  } = params;

  const autoAppliedDocsRef = useRef<Set<DocumentId>>(new Set());
  const dailySerendipitySeq = useWorkspaceShellStore((s) => s.dailySerendipitySeq);
  const lastSerendipitySeqRef = useRef(useWorkspaceShellStore.getState().dailySerendipitySeq);

  useEffect(() => {
    if (isReadOnly || !dailyCreated || !dailyDoc || !defaultDailyTemplateId || activeNodes.length > 0) return;
    if (autoAppliedDocsRef.current.has(dailyDoc.id)) return;
    if (hasAppliedDailyTemplate(dailyDoc.id)) return;
    autoAppliedDocsRef.current.add(dailyDoc.id);
    applyTemplateMutate(defaultDailyTemplateId);
  }, [activeNodes.length, applyTemplateMutate, dailyDoc, dailyCreated, defaultDailyTemplateId, isReadOnly]);

  const goDate = useCallback(
    (targetDate: string): void =>
      navigation.openDaily(targetDate, urlView !== undefined ? { view: urlView } : undefined),
    [navigation, urlView],
  );
  useDailyKeyboardShortcuts({ activeDate, goDate, setFocusRailOpen });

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
      if (matched) navigation.openSidePeek(matched.id);
      else inkadeNotifier.error(t("daily.docNotFound", { target: docIdOrSlug }));
    },
    [allDocs, navigation, t],
  );

  const handleClickTag = useCallback((tag: string): void => navigation.openLibrary({ tag }), [navigation]);
  return { goDate, handleOpenDocument, handleClickTag };
}
