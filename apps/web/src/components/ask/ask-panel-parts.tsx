import {
  asDocumentId,
  asSpaceId,
  resolveDocumentDisplayTitle,
  truncateText,
  type AskCitation,
  type DocumentId,
  type DocumentSummary,
  type Space,
  todayLocalDateString,
} from "@inkade/core";
import { RichMarkdownComposer, type RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeMutation, useLocalFirstCreateDocument } from "@inkade/sdk/react";
import { Button } from "@inkade/ui";
import { SendIcon, StopIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import type { CitedSourceItem } from "../../features/agents/CitedAnswerCard.tsx";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../lib/send-key.ts";
import { AskComposerContextChips } from "./AskComposerContextChips.tsx";
import type { AskScopeFilterState } from "./AskScopeControls.tsx";
import type { AskStreamState } from "./useAskStream.ts";

function formatCitationMarkdownLine(c: AskCitation): string {
  if (c.kind === "text") {
    return `- [${c.index}] [[${c.title}]]${c.headingPath ? ` — ${c.headingPath}` : ""}`;
  }
  const fieldsLabel = c.fieldKeys.length > 0 ? ` (${c.fieldKeys.join(", ")})` : "";
  return `- [${c.index}] ${c.target.entityType}: ${c.title}${fieldsLabel}`;
}

export function buildAskMarkdownExport(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  streamState: AskStreamState,
  activeDocs: readonly DocumentSummary[],
  selectedDocIds: readonly DocumentId[],
): string {
  const lines = [
    `## ${t("ask.articleQuestionHeading")}`,
    "",
    streamState.submittedQuestion,
    "",
    `## ${t("ask.articleAnswerHeading")}`,
    "",
    streamState.answerText.trim(),
  ];
  const referencedTitles = new Set<string>();
  if (streamState.citations.length > 0) {
    lines.push("", `## ${t("ask.articleCitationsHeading")}`, "");
    for (const c of streamState.citations) {
      referencedTitles.add(c.title);
      lines.push(formatCitationMarkdownLine(c));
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

export function mapAskCitationsToSourceItems(
  citations: readonly AskCitation[],
  submittedQuestion: string,
  untitledLabel: string,
): readonly CitedSourceItem[] {
  const terms = submittedQuestion
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2)
    .slice(0, 6);
  return citations.map((c): CitedSourceItem => {
    const docId = c.target.entityType === "document" ? asDocumentId(c.target.entityId) : undefined;
    if (c.kind === "text") {
      return {
        id: `${c.target.entityType}:${c.target.entityId}:${c.index}`,
        index: c.index,
        target: c.target,
        citationKind: "text",
        hop: c.hop,
        trustTier: c.trustTier,
        documentId: docId,
        spaceId: c.spaceId,
        headingPath: c.headingPath,
        nodeId: c.nodeId,
        documentTitle: c.title.trim() || untitledLabel,
        excerpt: c.excerpt,
        highlightTerms: terms,
        kind: c.docKind ?? undefined,
      };
    }
    return {
      id: `${c.target.entityType}:${c.target.entityId}:${c.index}`,
      index: c.index,
      target: c.target,
      citationKind: "record",
      fieldKeys: c.fieldKeys,
      hop: c.hop,
      trustTier: c.trustTier,
      documentId: docId,
      spaceId: c.spaceId,
      headingPath: null,
      nodeId: null,
      documentTitle: c.title.trim() || untitledLabel,
      excerpt: c.excerpt ?? c.summary,
      highlightTerms: terms,
    };
  });
}

export function useAskSaveActions(params: {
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
          spaceId: targetSpaceId,
          kind: "article",
          title: truncateText(rawTitle, 90),
          contentMarkdown: params.markdownExport,
          tags: ["ask-inkade"],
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
        const refLine = params.streamState.citations
          .slice(0, 4)
          .map((c) => `[[${c.title}]]`)
          .join(" ");
        const node = await client.outlineNodes.create({
          documentId: daily.document.id,
          parentNodeId: null,
          contentMarkdown: `${summaryLine}${refLine ? ` — ${refLine}` : ""} #ask-inkade`,
          checked: false,
        });
        await client.threadBindings.upsert({
          target: { entityType: "outline_node", entityId: node.id },
          spaceId: daily.document.spaceId,
          anchor: { nodeId: node.id },
          adeKind: "any",
          externalThreadId: `thr_ask_${Date.now().toString(36)}`,
          title: summaryLine.slice(0, 80),
          status: "queued",
          lastSummary: params.streamState.answerText.trim().slice(0, 500),
          unreadResult: false,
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

export function AskComposerForm({
  variant,
  question,
  setQuestion,
  composerRef,
  spaces,
  activeDocs,
  attachedRouteDoc,
  onRemoveActiveDoc,
  isMultiSourceScope,
  isStreaming,
  scope,
  setScope,
  runAsk,
  stopStream,
  submitQuestion,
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
    if (event.defaultPrevented) return;
    if (!shouldSubmitWithSendKey(event, sendMessageKey)) return;
    if (!question.trim()) return;
    event.preventDefault();
    void submitQuestion(question);
  };

  return (
    <form
      className="flex flex-col gap-2 rounded-xl border border-border bg-card p-2.5 shadow-[var(--shadow-card)] transition-colors focus-within:border-foreground/30"
      onSubmit={(e) => {
        e.preventDefault();
        void submitQuestion(question);
      }}
    >
      <AskComposerContextChips
        attachedRouteDoc={attachedRouteDoc}
        isMultiSourceScope={isMultiSourceScope}
        isStreaming={isStreaming}
        onRemoveActiveDoc={onRemoveActiveDoc}
        onSelectTemplate={(key, prompt) => {
          const nextScope: AskScopeFilterState =
            key === "deep" ? { ...scope, depth: "detailed" } : scope;
          if (key === "deep") setScope(nextScope);
          setQuestion(prompt);
          void runAsk(prompt, nextScope);
        }}
      />
      <div onKeyDown={submitFromKeyDown}>
        <RichMarkdownComposer
          ariaLabel={t("ask.pageTitle")}
          docId={attachedRouteDoc?.id}
          minRows={variant === "drawer" ? 2 : 3}
          onChange={setQuestion}
          onSubmit={
            sendMessageKey === "enter" ? ({ markdown }) => void submitQuestion(markdown) : undefined
          }
          placeholder={t("ask.placeholder")}
          preset="inline"
          ref={composerRef}
          showFooterHint={false}
          spaces={spaces}
          testId="ask-inkade-composer"
          value={question}
          variant="borderless"
          workspaceDocs={activeDocs}
        />
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border/50 pt-2">
        {isStreaming ? (
          <Button onClick={stopStream} size="xs" type="button" variant="outline">
            <StopIcon className="size-3.5" />
            <span>{t("ask.stop")}</span>
          </Button>
        ) : (
          <Button disabled={!question.trim()} size="xs" type="submit">
            <SendIcon className="size-3.5" />
            <span>{t("ask.submit")}</span>
          </Button>
        )}
      </div>
    </form>
  );
}
