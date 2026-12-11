import {
  asDocumentId,
  isDocumentSavedView,
  resolveDocumentDisplayTitle,
  type DocumentId,
} from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeProjects,
  useInkadeSavedViews,
  useInkadeSpaces,
} from "@inkade/sdk/react";
import { cn } from "@inkade/ui";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CitedSourceItem } from "../../features/agents/CitedAnswerCard.tsx";
import {
  type ShellAskPrefill,
  useWorkspaceShellStore,
} from "../../features/shell/workspace-shell-store.ts";
import { extractRouteEntityIds } from "../shell/route-meta-resolver.ts";
import { useActiveWorkspaceDocuments } from "../shell/workspace-documents.ts";
import {
  AskComposerForm,
  buildAskMarkdownExport,
  mapAskCitationsToSourceItems,
  useAskSaveActions,
} from "./ask-panel-parts.tsx";
import { AskResultsPane } from "./AskResultsPane.tsx";
import {
  AskScopeControls,
  INITIAL_ASK_SCOPE_STATE,
  type AskScopeFilterState,
} from "./AskScopeControls.tsx";
import { useAskStream } from "./useAskStream.ts";

export interface AskInkadePanelProps {
  readonly variant?: "page" | "drawer" | undefined;
  readonly onClose?: (() => void) | undefined;
}

function applyAskPrefillToScope(
  prev: AskScopeFilterState,
  askPrefill: ShellAskPrefill,
  hasPinnedEntities: boolean,
): AskScopeFilterState {
  return {
    ...prev,
    contextMode: askPrefill.contextMode,
    selectedSpaceId: askPrefill.spaceId ?? "",
    selectedViewId: askPrefill.savedViewId ?? "",
    selectedTag: askPrefill.tag ?? "",
    selectedDocIds: askPrefill.selectedDocIds ? [...askPrefill.selectedDocIds] : [],
    selectedTaskIds: askPrefill.selectedTaskIds ? [...askPrefill.selectedTaskIds] : [],
    selectedProjectIds: askPrefill.selectedProjectIds ? [...askPrefill.selectedProjectIds] : [],
    commentIds: askPrefill.commentIds ? [...askPrefill.commentIds] : [],
    strictGrounded:
      askPrefill.strictGrounded ?? (askPrefill.contextMode === "entities" || hasPinnedEntities),
    depth: askPrefill.depth ?? prev.depth,
  };
}

function buildEffectiveAskScope(
  scope: AskScopeFilterState,
  attachedRouteDocId: DocumentId | null,
  mentionedDocIds: readonly DocumentId[],
): AskScopeFilterState {
  const mergedDocIds = [
    ...new Set([...(attachedRouteDocId ? [attachedRouteDocId] : []), ...scope.selectedDocIds, ...mentionedDocIds]),
  ].slice(0, 10);
  const hasExtraEntities =
    scope.commentIds.length > 0 || scope.selectedTaskIds.length > 0 || scope.selectedProjectIds.length > 0;
  if ((mergedDocIds.length > 0 || hasExtraEntities) && scope.contextMode === "all") {
    return { ...scope, contextMode: "entities", selectedDocIds: mergedDocIds };
  }
  if (mergedDocIds.length > scope.selectedDocIds.length && scope.contextMode === "entities") {
    return { ...scope, selectedDocIds: mergedDocIds };
  }
  return scope;
}

function openAskCitationTarget(
  cite: CitedSourceItem,
  navigate: ReturnType<typeof useNavigate>,
  onClose?: () => void,
): void {
  if (cite.target?.entityType === "project") {
    void navigate({ to: "/projects/$projectId", params: { projectId: cite.target.entityId } });
    onClose?.();
    return;
  }
  if (cite.target?.entityType === "task") {
    void navigate({ to: "/tasks" });
    onClose?.();
    return;
  }
  if (!cite.documentId) return;
  void navigate({
    to: "/docs/$docId",
    params: { docId: cite.documentId },
    search: {
      ...(cite.nodeId ? { nodeId: cite.nodeId } : {}),
      ...(cite.headingPath ? { heading: cite.headingPath } : {}),
    },
  });
  onClose?.();
}

function useAskPanelScopeState() {
  const { t } = useInkadeTranslation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const spacesQuery = useInkadeSpaces();
  const projectsQuery = useInkadeProjects({});
  const savedViewsQuery = useInkadeSavedViews();
  const { activeDocs } = useActiveWorkspaceDocuments();
  const spaces = useMemo(() => (spacesQuery.data ?? []).filter((s) => !s.archivedAt), [spacesQuery.data]);
  const projects = useMemo(() => (projectsQuery.data ?? []).filter((p) => !p.archivedAt), [projectsQuery.data]);
  const savedViews = useMemo(() => (savedViewsQuery.data ?? []).filter(isDocumentSavedView), [savedViewsQuery.data]);
  const activeRouteDocId = useMemo(() => extractRouteEntityIds({ pathname }).docId ?? null, [pathname]);
  const activeRouteDoc = useMemo(
    () => (activeRouteDocId ? (activeDocs.find((d) => d.id === activeRouteDocId) ?? null) : null),
    [activeDocs, activeRouteDocId],
  );
  const [activeDocChipEnabled, setActiveDocChipEnabled] = useState(true);
  useEffect(() => {
    setActiveDocChipEnabled(true);
  }, [activeRouteDocId]);

  const [question, setQuestion] = useState("");
  const [scope, setScope] = useState<AskScopeFilterState>(INITIAL_ASK_SCOPE_STATE);
  const askPrefill = useWorkspaceShellStore((s) => s.askPrefill);
  const clearAskPrefill = useWorkspaceShellStore((s) => s.clearAskPrefill);

  useEffect(() => {
    if (!askPrefill) return;
    const hasPinnedEntities =
      (askPrefill.commentIds?.length ?? 0) > 0 ||
      (askPrefill.selectedTaskIds?.length ?? 0) > 0 ||
      (askPrefill.selectedProjectIds?.length ?? 0) > 0;
    setScope((prev) => applyAskPrefillToScope(prev, askPrefill, hasPinnedEntities));
    if (askPrefill.contextMode === "entities" || hasPinnedEntities) setActiveDocChipEnabled(false);
    if (askPrefill.question) setQuestion(askPrefill.question);
    clearAskPrefill();
  }, [askPrefill, clearAskPrefill]);

  const filteredPickDocs = useMemo(() => {
    const q = scope.docSearchQuery.trim().toLowerCase();
    return (
      q
        ? activeDocs.filter((d) =>
            resolveDocumentDisplayTitle(d, t("common.untitled")).toLowerCase().includes(q),
          )
        : activeDocs
    ).slice(0, 24);
  }, [activeDocs, scope.docSearchQuery, t]);

  const handleToggleDoc = useCallback((docId: DocumentId) => {
    setScope((prev) => {
      if (prev.selectedDocIds.includes(docId)) {
        return { ...prev, selectedDocIds: prev.selectedDocIds.filter((id) => id !== docId) };
      }
      if (prev.selectedDocIds.length >= 10) return prev;
      return { ...prev, selectedDocIds: [...prev.selectedDocIds, docId] };
    });
  }, []);

  return {
    spaces,
    projects,
    savedViews,
    activeDocs,
    attachedRouteDoc: activeDocChipEnabled ? activeRouteDoc : null,
    setActiveDocChipEnabled,
    question,
    setQuestion,
    scope,
    setScope,
    filteredPickDocs,
    handleToggleDoc,
  };
}

function isAskMultiSourceScope(scope: AskScopeFilterState): boolean {
  return (
    scope.selectedDocIds.length > 0 ||
    scope.selectedTaskIds.length > 0 ||
    scope.selectedProjectIds.length > 0 ||
    scope.commentIds.length > 0 ||
    scope.contextMode === "space" ||
    scope.contextMode === "project" ||
    scope.contextMode === "savedView" ||
    scope.contextMode === "tag"
  );
}

function useAskSubmitAndExport(params: {
  readonly scope: AskScopeFilterState;
  readonly spaces: ReturnType<typeof useAskPanelScopeState>["spaces"];
  readonly activeDocs: ReturnType<typeof useAskPanelScopeState>["activeDocs"];
  readonly attachedRouteDocId: DocumentId | null;
  readonly composerRef: React.RefObject<RichMarkdownComposerHandle | null>;
  readonly setQuestion: (q: string) => void;
  readonly onClose?: (() => void) | undefined;
}) {
  const { t, i18n } = useInkadeTranslation();
  const targetLanguage: "zh-CN" | "en-US" =
    i18n.language === "en-US" || i18n.language.startsWith("en") ? "en-US" : "zh-CN";
  const { state: streamState, runAsk, stopStream, clearStream } = useAskStream(targetLanguage);
  const { attachedRouteDocId, composerRef, onClose, scope, setQuestion, spaces, activeDocs } = params;

  const submitQuestion = useCallback(
    async (promptText: string) => {
      const livePrompt = (composerRef.current?.flushMarkdown() ?? promptText).trim() || promptText.trim();
      if (!livePrompt) return;
      const mentionedDocIds = (composerRef.current?.getMentionedDocIds() ?? []).map((id) => asDocumentId(id));
      const effectiveScope = buildEffectiveAskScope(scope, attachedRouteDocId, mentionedDocIds);
      try {
        if (await runAsk(livePrompt, effectiveScope)) {
          setQuestion("");
          composerRef.current?.clear();
        }
      } catch {
        /* captured by useAskStream */
      }
    },
    [attachedRouteDocId, composerRef, runAsk, scope, setQuestion],
  );

  const untitledLabel = t("common.untitled");
  const citedCardItems = useMemo(
    () => mapAskCitationsToSourceItems(streamState.citations, streamState.submittedQuestion, untitledLabel),
    [streamState.citations, streamState.submittedQuestion, untitledLabel],
  );
  const markdownExport = useMemo(
    () => buildAskMarkdownExport(t, streamState, activeDocs, scope.selectedDocIds),
    [activeDocs, scope.selectedDocIds, streamState, t],
  );
  const { saveArticleMutation, sendAdeMutation } = useAskSaveActions({
    streamState,
    scope,
    spaces,
    markdownExport,
    onClose,
  });

  return {
    streamState,
    runAsk,
    stopStream,
    clearStream,
    submitQuestion,
    citedCardItems,
    markdownExport,
    saveArticleMutation,
    sendAdeMutation,
  };
}

export function AskInkadePanel({ variant = "page", onClose }: AskInkadePanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);
  const scopeState = useAskPanelScopeState();
  const actions = useAskSubmitAndExport({
    scope: scopeState.scope,
    spaces: scopeState.spaces,
    activeDocs: scopeState.activeDocs,
    attachedRouteDocId: scopeState.attachedRouteDoc?.id ?? null,
    composerRef,
    setQuestion: scopeState.setQuestion,
    onClose,
  });

  return (
    <div className={cn("flex h-full min-h-0 flex-col gap-3.5", variant === "drawer" ? "p-3.5" : "")}>
      <AskScopeControls
        filteredPickDocs={scopeState.filteredPickDocs}
        onPatchScope={(patch) => scopeState.setScope((p) => ({ ...p, ...patch }))}
        onToggleDoc={scopeState.handleToggleDoc}
        projects={scopeState.projects}
        savedViews={scopeState.savedViews}
        scope={scopeState.scope}
        spaces={scopeState.spaces}
      />
      <AskResultsPane
        citedCardItems={actions.citedCardItems}
        hasSpaces={scopeState.spaces.length > 0}
        markdownExport={actions.markdownExport}
        onClear={actions.clearStream}
        onConfigureAi={() => {
          void navigate({ to: "/settings/$section", params: { section: "rag" } });
          onClose?.();
        }}
        onOpenCitation={(cite) => openAskCitationTarget(cite, navigate, onClose)}
        onPickSuggestion={(item) => {
          scopeState.setQuestion(item);
          void actions.submitQuestion(item);
        }}
        onSaveAsArticle={() => actions.saveArticleMutation.mutate(undefined)}
        onSendToAde={() => actions.sendAdeMutation.mutate(undefined)}
        savePending={actions.saveArticleMutation.isPending}
        sendAdePending={actions.sendAdeMutation.isPending}
        streamState={actions.streamState}
        suggestions={[t("ask.suggestion1"), t("ask.suggestion2"), t("ask.suggestion3")]}
      />
      <AskComposerForm
        activeDocs={scopeState.activeDocs}
        attachedRouteDoc={scopeState.attachedRouteDoc}
        composerRef={composerRef}
        isMultiSourceScope={isAskMultiSourceScope(scopeState.scope)}
        isStreaming={actions.streamState.phase === "streaming"}
        onRemoveActiveDoc={() => scopeState.setActiveDocChipEnabled(false)}
        question={scopeState.question}
        runAsk={actions.runAsk}
        scope={scopeState.scope}
        setQuestion={scopeState.setQuestion}
        setScope={scopeState.setScope}
        spaces={scopeState.spaces}
        stopStream={actions.stopStream}
        submitQuestion={actions.submitQuestion}
        variant={variant}
      />
    </div>
  );
}
