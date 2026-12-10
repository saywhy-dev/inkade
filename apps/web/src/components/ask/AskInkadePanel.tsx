import {
  asDocumentId,
  asSpaceId,
  isDocumentSavedView,
  resolveDocumentDisplayTitle,
  truncateText,
  type DocumentId,
  type DocumentSummary,
  type Space,
  todayLocalDateString,
} from "@inkade/core";
import { RichMarkdownComposer, type RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeMutation,
  useInkadeSavedViews,
  useInkadeSpaces,
  useLocalFirstCreateDocument,
} from "@inkade/sdk/react";
import { Badge, Button, cn } from "@inkade/ui";
import { CloseIcon, DocumentTextIcon, SendIcon, StopIcon } from "@inkade/ui/icons";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CitedSourceItem } from "../../features/agents/CitedAnswerCard.tsx";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../lib/send-key.ts";
import { extractRouteEntityIds } from "../shell/route-meta-resolver.ts";
import { useActiveWorkspaceDocuments } from "../shell/workspace-documents.ts";
import { AskResultsPane } from "./AskResultsPane.tsx";
import {
  AskScopeControls,
  INITIAL_ASK_SCOPE_STATE,
  type AskScopeFilterState,
} from "./AskScopeControls.tsx";
import { type AskStreamState, useAskStream } from "./useAskStream.ts";

export interface AskInkadePanelProps {
  readonly variant?: "page" | "drawer" | undefined;
  readonly onClose?: (() => void) | undefined;
}

function buildAskMarkdownExport(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  streamState: AskStreamState,
  activeDocs: readonly DocumentSummary[],
  selectedDocIds: readonly DocumentId[],
): string {
  const lines = [
    `## ${t("ask.articleQuestionHeading")}`, "", streamState.submittedQuestion,
    "", `## ${t("ask.articleAnswerHeading")}`, "", streamState.answerText.trim(),
  ];
  const referencedTitles = new Set<string>();
  if (streamState.citations.length > 0) {
    lines.push("", `## ${t("ask.articleCitationsHeading")}`, "");
    for (const c of streamState.citations) {
      referencedTitles.add(c.title);
      lines.push(`- [${c.index}] [[${c.title}]]${c.headingPath ? ` — ${c.headingPath}` : ""}`);
    }
  }
  const extraSourceDocs = activeDocs.filter(
    (d) => selectedDocIds.includes(d.id) && !referencedTitles.has(d.title),
  );
  if (extraSourceDocs.length > 0) {
    lines.push("", `## ${t("ask.articleSourceDocsHeading")}`, "");
    for (const doc of extraSourceDocs) {
      lines.push(`- [[${resolveDocumentDisplayTitle(doc, t("common.untitled"))}]]`);
    }
  }
  return lines.join("\n");
}

function useAskSaveActions(params: {
  readonly streamState: AskStreamState;
  readonly scope: AskScopeFilterState;
  readonly spaces: readonly Space[];
  readonly markdownExport: string;
  readonly onClose?: (() => void) | undefined;
}) {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const localFirstCreateDoc = useLocalFirstCreateDocument();

  const saveArticleMutation = useInkadeMutation(
    {
      mutationFn: async () => {
        const targetSpaceId =
          (params.scope.contextMode === "space" && params.scope.selectedSpaceId
            ? asSpaceId(params.scope.selectedSpaceId)
            : undefined) ??
          params.spaces.find((s) => s.slug === "research")?.id ??
          params.spaces[0]?.id;
        if (!targetSpaceId) throw new Error(t("ask.pickSpacePlaceholder"));
        const rawTitle = params.streamState.submittedQuestion.trim() || t("ask.pageTitle");
        const created = await localFirstCreateDoc.mutateAsync({
          spaceId: targetSpaceId, kind: "article", title: truncateText(rawTitle, 90),
          contentMarkdown: params.markdownExport, tags: ["ask-inkade"],
        });
        return created.document;
      },
      onSuccessInvalidate: ({ data, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId: data.id, kind: data.kind }),
    },
    {
      onSuccess: (doc) => {
        inkadeNotifier.success(t("ask.savedAsArticleToast"));
        void navigate({ to: "/docs/$docId", params: { docId: doc.id } });
        params.onClose?.();
      },
      onError: (err) => inkadeNotifier.error(t("ask.saveArticleFailedToast"), err),
    },
  );

  const sendAdeMutation = useInkadeMutation(
    {
      mutationFn: async (client) => {
        const today = todayLocalDateString();
        const daily = await client.documents.getDaily(today);
        const summaryLine = params.streamState.submittedQuestion.trim().slice(0, 140);
        const refLine = params.streamState.citations.slice(0, 4).map((c) => `[[${c.title}]]`).join(" ");
        const node = await client.outlineNodes.create({
          documentId: daily.document.id, parentNodeId: null,
          contentMarkdown: `${summaryLine}${refLine ? ` — ${refLine}` : ""} #ask-inkade`, checked: false,
        });
        await client.threadBindings.upsert({
          documentId: daily.document.id, nodeId: node.id, adeKind: "any",
          externalThreadId: `thr_ask_${Date.now().toString(36)}`, title: summaryLine.slice(0, 80),
          status: "queued", lastSummary: params.streamState.answerText.trim().slice(0, 500), unreadResult: false,
        });
        return today;
      },
      onSuccessInvalidate: ({ data: today, queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) }),
        ...inkadeInvalidations.threadBindingChanged(queryClient),
      ],
    },
    {
      onSuccess: () => inkadeNotifier.success(t("ask.sentToAdeToast")),
      onError: (err) => inkadeNotifier.error(t("ask.sendToAdeFailedToast"), err),
    },
  );

  return { saveArticleMutation, sendAdeMutation };
}

function AskComposerForm({
  variant, question, setQuestion, composerRef, spaces, activeDocs, attachedRouteDoc,
  onRemoveActiveDoc, isMultiSourceScope, isStreaming, scope, setScope, runAsk, stopStream, submitQuestion,
}: {
  readonly variant: "page" | "drawer";
  readonly question: string;
  readonly setQuestion: (value: string) => void;
  readonly composerRef: React.RefObject<RichMarkdownComposerHandle | null>;
  readonly spaces: readonly Space[];
  readonly activeDocs: readonly DocumentSummary[];
  readonly attachedRouteDoc: DocumentSummary | null;
  readonly onRemoveActiveDoc: () => void;
  readonly isMultiSourceScope: boolean;
  readonly isStreaming: boolean;
  readonly scope: AskScopeFilterState;
  readonly setScope: React.Dispatch<React.SetStateAction<AskScopeFilterState>>;
  readonly runAsk: (prompt: string, nextScope: AskScopeFilterState) => Promise<boolean>;
  readonly stopStream: () => void;
  readonly submitQuestion: (promptText: string) => Promise<void>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sendMessageKey = useSendMessageKey();
  const submitFromKeyDown = (event: React.KeyboardEvent): void => {
    // The composer already prevented + submitted (e.g. `enter` mode) — never double-submit.
    if (event.defaultPrevented) return;
    if (!shouldSubmitWithSendKey(event, sendMessageKey)) return;
    if (!question.trim()) return;
    event.preventDefault();
    void submitQuestion(question);
  };
  const synthesisTemplates = useMemo(
    () => [
      { key: "matrix", label: t("ask.templateMatrixLabel"), prompt: t("ask.templateMatrixPrompt") },
      { key: "consensus", label: t("ask.templateConsensusLabel"), prompt: t("ask.templateConsensusPrompt") },
      { key: "deep", label: t("ask.templateDeepSummaryLabel"), prompt: t("ask.templateDeepSummaryPrompt") },
      { key: "actions", label: t("ask.templateActionsLabel"), prompt: t("ask.templateActionsPrompt") },
    ],
    [t],
  );

  return (
    <form className="flex flex-col gap-2 rounded-xl border border-border bg-card p-2.5 shadow-[var(--shadow-card)] transition-colors focus-within:border-foreground/30" onSubmit={(e) => { e.preventDefault(); void submitQuestion(question); }}>
      {isMultiSourceScope && !isStreaming ? (
        <div className="flex flex-wrap items-center gap-1 px-0.5" data-testid="ask-synthesis-templates">
          {synthesisTemplates.map((tpl) => (
            <button
              className="cursor-pointer rounded-full border border-border/80 bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-muted hover:text-foreground"
              key={tpl.key}
              onClick={() => {
                const nextScope: AskScopeFilterState = tpl.key === "deep" ? { ...scope, depth: "detailed" } : scope;
                if (tpl.key === "deep") setScope(nextScope);
                setQuestion(tpl.prompt);
                void runAsk(tpl.prompt, nextScope);
              }}
              type="button"
            >
              {tpl.label}
            </button>
          ))}
        </div>
      ) : null}
      {attachedRouteDoc ? (
        <div className="flex flex-wrap items-center gap-1.5 px-1">
          <Badge className="gap-1" size="sm" variant="info">
            <DocumentTextIcon className="size-3" />
            <span className="max-w-52 truncate">
              {t("ask.activeDocContextChip", { title: resolveDocumentDisplayTitle(attachedRouteDoc, t("common.untitled")) })}
            </span>
            <button aria-label={t("ask.removeActiveDocAria")} className="inline-flex cursor-pointer items-center text-current/80 hover:text-current" onClick={onRemoveActiveDoc} type="button">
              <CloseIcon className="size-2.5" />
            </button>
          </Badge>
        </div>
      ) : null}
      <div onKeyDown={submitFromKeyDown}>
        <RichMarkdownComposer
          ariaLabel={t("ask.pageTitle")} docId={attachedRouteDoc?.id} minRows={variant === "drawer" ? 2 : 3}
          onChange={setQuestion}
          onSubmit={
            sendMessageKey === "enter"
              ? ({ markdown }) => void submitQuestion(markdown)
              : undefined
          }
          placeholder={t("ask.placeholder")} preset="inline" ref={composerRef} showFooterHint={false}
          spaces={spaces} testId="ask-inkade-composer" value={question} variant="borderless" workspaceDocs={activeDocs}
        />
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border/50 pt-2">
        {isStreaming ? (
          <Button onClick={stopStream} size="xs" type="button" variant="outline"><StopIcon className="size-3.5" /><span>{t("ask.stop")}</span></Button>
        ) : (
          <Button disabled={!question.trim()} size="xs" type="submit"><SendIcon className="size-3.5" /><span>{t("ask.submit")}</span></Button>
        )}
      </div>
    </form>
  );
}

export function AskInkadePanel({ variant = "page", onClose }: AskInkadePanelProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const spacesQuery = useInkadeSpaces();
  const savedViewsQuery = useInkadeSavedViews();
  const { activeDocs } = useActiveWorkspaceDocuments();
  const spaces = useMemo(() => (spacesQuery.data ?? []).filter((s) => !s.archivedAt), [spacesQuery.data]);
  const activeRouteDocId = useMemo(() => extractRouteEntityIds({ pathname }).docId ?? null, [pathname]);
  const activeRouteDoc = useMemo(() => (activeRouteDocId ? (activeDocs.find((d) => d.id === activeRouteDocId) ?? null) : null), [activeDocs, activeRouteDocId]);
  const [activeDocChipEnabled, setActiveDocChipEnabled] = useState(true);
  useEffect(() => { setActiveDocChipEnabled(true); }, [activeRouteDocId]);
  const attachedRouteDoc = activeDocChipEnabled ? activeRouteDoc : null;

  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);
  const [question, setQuestion] = useState("");
  const [scope, setScope] = useState<AskScopeFilterState>(INITIAL_ASK_SCOPE_STATE);
  const askPrefill = useWorkspaceShellStore((s) => s.askPrefill);
  const clearAskPrefill = useWorkspaceShellStore((s) => s.clearAskPrefill);

  useEffect(() => {
    if (!askPrefill) return;
    setScope((prev) => ({
      ...prev, contextMode: askPrefill.contextMode, selectedSpaceId: askPrefill.spaceId ?? "",
      selectedViewId: askPrefill.savedViewId ?? "", selectedTag: askPrefill.tag ?? "",
      selectedDocIds: askPrefill.selectedDocIds ? [...askPrefill.selectedDocIds] : [],
      highlightIds: askPrefill.highlightIds ? [...askPrefill.highlightIds] : [],
      strictGrounded: askPrefill.strictGrounded ?? (askPrefill.contextMode === "documents" || (askPrefill.highlightIds?.length ?? 0) > 0),
      depth: askPrefill.depth ?? prev.depth,
    }));
    if (askPrefill.contextMode === "documents" || (askPrefill.highlightIds?.length ?? 0) > 0) setActiveDocChipEnabled(false);
    if (askPrefill.question) setQuestion(askPrefill.question);
    clearAskPrefill();
  }, [askPrefill, clearAskPrefill]);

  const targetLanguage: "zh-CN" | "en-US" = i18n.language === "en-US" || i18n.language.startsWith("en") ? "en-US" : "zh-CN";
  const { state: streamState, runAsk, stopStream, clearStream } = useAskStream(targetLanguage);
  const filteredPickDocs = useMemo(() => {
    const q = scope.docSearchQuery.trim().toLowerCase();
    return (q ? activeDocs.filter((d) => resolveDocumentDisplayTitle(d, t("common.untitled")).toLowerCase().includes(q)) : activeDocs).slice(0, 24);
  }, [activeDocs, scope.docSearchQuery, t]);

  const handleToggleDoc = useCallback((docId: DocumentId) => {
    setScope((prev) => {
      if (prev.selectedDocIds.includes(docId)) return { ...prev, selectedDocIds: prev.selectedDocIds.filter((id) => id !== docId) };
      if (prev.selectedDocIds.length >= 10) return prev;
      return { ...prev, selectedDocIds: [...prev.selectedDocIds, docId] };
    });
  }, []);

  const submitQuestion = useCallback(async (promptText: string) => {
    const livePrompt = (composerRef.current?.flushMarkdown() ?? promptText).trim() || promptText.trim();
    if (!livePrompt) return;
    const mentionedDocIds = (composerRef.current?.getMentionedDocIds() ?? []).map((id) => asDocumentId(id));
    const mergedDocIds = [...new Set([...(attachedRouteDoc ? [attachedRouteDoc.id] : []), ...scope.selectedDocIds, ...mentionedDocIds])].slice(0, 10);
    let effectiveScope: AskScopeFilterState = scope;
    if (mergedDocIds.length > 0 && scope.contextMode === "all" && scope.highlightIds.length === 0) effectiveScope = { ...scope, contextMode: "documents", selectedDocIds: mergedDocIds };
    else if (mergedDocIds.length > scope.selectedDocIds.length && scope.contextMode === "documents") effectiveScope = { ...scope, selectedDocIds: mergedDocIds };
    try { if (await runAsk(livePrompt, effectiveScope)) { setQuestion(""); composerRef.current?.clear(); } } catch { /* captured by useAskStream */ }
  }, [attachedRouteDoc, runAsk, scope]);

  const citedCardItems: readonly CitedSourceItem[] = useMemo(() => {
    const terms = streamState.submittedQuestion.split(/\s+/).map((w) => w.trim()).filter((w) => w.length >= 2).slice(0, 6);
    return streamState.citations.map((c) => ({ id: `${c.docId}:${c.index}`, index: c.index, documentId: c.docId, spaceId: c.spaceId, headingPath: c.headingPath, nodeId: c.nodeId, documentTitle: c.title.trim() || t("common.untitled"), excerpt: c.excerpt, highlightTerms: terms, kind: c.kind }));
  }, [streamState.citations, streamState.submittedQuestion, t]);
  const markdownExport = useMemo(() => buildAskMarkdownExport(t, streamState, activeDocs, scope.selectedDocIds), [activeDocs, scope.selectedDocIds, streamState, t]);
  const { saveArticleMutation, sendAdeMutation } = useAskSaveActions({ streamState, scope, spaces, markdownExport, onClose });
  const isMultiSourceScope = scope.selectedDocIds.length > 0 || scope.highlightIds.length > 0 || scope.contextMode === "space" || scope.contextMode === "savedView" || scope.contextMode === "tag";

  return (
    <div className={cn("flex h-full min-h-0 flex-col gap-3.5", variant === "drawer" ? "p-3.5" : "")}>
      <AskScopeControls filteredPickDocs={filteredPickDocs} onPatchScope={(patch) => setScope((p) => ({ ...p, ...patch }))} onToggleDoc={handleToggleDoc} savedViews={(savedViewsQuery.data ?? []).filter(isDocumentSavedView)} scope={scope} spaces={spaces} />
      <AskResultsPane
        citedCardItems={citedCardItems} hasSpaces={spaces.length > 0} markdownExport={markdownExport} onClear={clearStream}
        onConfigureAi={() => { void navigate({ to: "/settings/$section", params: { section: "rag" } }); onClose?.(); }}
        onOpenCitation={(cite) => {
          if (!cite.documentId) return;
          void navigate({ to: "/docs/$docId", params: { docId: cite.documentId }, search: { ...(cite.nodeId ? { nodeId: cite.nodeId } : {}), ...(cite.headingPath ? { heading: cite.headingPath } : {}) } });
          onClose?.();
        }}
        onPickSuggestion={(item) => { setQuestion(item); void submitQuestion(item); }}
        onSaveAsArticle={() => saveArticleMutation.mutate(undefined)} onSendToAde={() => sendAdeMutation.mutate(undefined)}
        savePending={saveArticleMutation.isPending} sendAdePending={sendAdeMutation.isPending}
        streamState={streamState} suggestions={[t("ask.suggestion1"), t("ask.suggestion2"), t("ask.suggestion3")]}
      />
      <AskComposerForm
        activeDocs={activeDocs} attachedRouteDoc={attachedRouteDoc} composerRef={composerRef}
        isMultiSourceScope={isMultiSourceScope} isStreaming={streamState.phase === "streaming"}
        onRemoveActiveDoc={() => setActiveDocChipEnabled(false)} question={question} runAsk={runAsk}
        scope={scope} setQuestion={setQuestion} setScope={setScope} spaces={spaces} stopStream={stopStream}
        submitQuestion={submitQuestion} variant={variant}
      />
    </div>
  );
}
