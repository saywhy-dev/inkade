import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, CopyButton, ScrollArea, ThinkingIndicator } from "@inkade/ui";
import { ChatSquareCodeIcon } from "@solar-icons/react/linear/chat-square-code";
import { DangerCircleIcon } from "@solar-icons/react/linear/danger-circle";
import { FileAddIcon } from "@solar-icons/react/linear/file-add";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import { Tuning2Icon } from "@solar-icons/react/linear/tuning-2";
import type React from "react";
import { AgentStepsLog } from "../../features/agents/AgentStepsLog.tsx";
import { CitedAnswerCard, type CitedSourceItem } from "../../features/agents/CitedAnswerCard.tsx";
import type { AskStreamState } from "./useAskStream.ts";

export interface AskResultsPaneProps {
  readonly streamState: AskStreamState;
  readonly citedCardItems: readonly CitedSourceItem[];
  readonly suggestions: readonly string[];
  readonly hasSpaces: boolean;
  readonly savePending: boolean;
  readonly sendAdePending: boolean;
  readonly markdownExport: string;
  readonly onPickSuggestion: (item: string) => void;
  readonly onConfigureAi: () => void;
  readonly onOpenCitation: (cite: CitedSourceItem) => void;
  readonly onSaveAsArticle: () => void;
  readonly onSendToAde: () => void;
  readonly onClear: () => void;
}

function AskAnswerActionBar({
  hasSpaces,
  savePending,
  sendAdePending,
  markdownExport,
  onSaveAsArticle,
  onSendToAde,
  onClear,
}: Pick<AskResultsPaneProps, "hasSpaces" | "savePending" | "sendAdePending" | "markdownExport" | "onSaveAsArticle" | "onSendToAde" | "onClear">): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2 border-t pt-3">
      <CopyButton copiedLabel={t("ask.copiedAnswerToast")} label={t("ask.copyAnswer")} showLabel size="sm" value={markdownExport} variant="outline" />
      <Button disabled={!hasSpaces} loading={savePending} onClick={onSaveAsArticle} size="sm" variant="outline">
        <FileAddIcon className="size-3.5" /><span>{savePending ? t("ask.savingArticle") : t("ask.saveAsArticle")}</span>
      </Button>
      <Button loading={sendAdePending} onClick={onSendToAde} size="sm" variant="outline">
        <ChatSquareCodeIcon className="size-3.5" /><span>{sendAdePending ? t("ask.sendingToAde") : t("ask.sendToAde")}</span>
      </Button>
      <Button className="ml-auto" onClick={onClear} size="sm" variant="ghost">
        <TrashBinMinimalisticIcon className="size-3.5" /><span>{t("ask.clear")}</span>
      </Button>
    </div>
  );
}

export function AskResultsPane(props: AskResultsPaneProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { streamState, citedCardItems, suggestions } = props;
  const isStreaming = streamState.phase === "streaming";
  const hasConversation = Boolean(
    streamState.submittedQuestion || streamState.answerText || streamState.citations.length > 0 || streamState.error,
  );

  return (
    <ScrollArea className="min-h-0 flex-1 pr-1">
      {!hasConversation ? (
        <div className="flex flex-col items-start justify-center gap-3 rounded-xl border border-dashed bg-muted/20 p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <SparklesIcon className="size-4 text-primary" /><span>{t("ask.emptyTitle")}</span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">{t("ask.emptyDesc")}</p>
          <div className="flex flex-wrap gap-2 pt-1">
            {suggestions.map((item) => (
              <button className="cursor-pointer rounded-full border bg-card px-3 py-1 text-left text-xs text-foreground transition-colors duration-[var(--duration-micro)] hover:bg-muted" key={item} onClick={() => props.onPickSuggestion(item)} type="button">
                {item}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4 pb-2">
          {streamState.submittedQuestion ? (
            <div className="rounded-lg border bg-muted/40 px-3.5 py-2.5 text-sm font-medium text-foreground">
              <InkadeInlineMarkdown text={streamState.submittedQuestion} />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {isStreaming ? <ThinkingIndicator label={t("ask.streaming")} size="sm" /> : null}
              {streamState.provider ? (
                <Badge size="sm" variant={streamState.fallbackMode ? "secondary" : "success"}>
                  {streamState.fallbackMode ? t("ask.offlineEvidenceBadge") : t("ask.llmBadge", { provider: streamState.provider, model: streamState.model })}
                </Badge>
              ) : null}
              {streamState.citations.length > 0 ? <Badge size="sm" variant="outline">{t("ask.citationsHeading", { count: streamState.citations.length })}</Badge> : null}
            </div>
            {streamState.fallbackMode ? (
              <Button onClick={props.onConfigureAi} size="xs" variant="ghost"><Tuning2Icon className="size-3" /><span>{t("ask.configureAiLink")}</span></Button>
            ) : null}
          </div>
          {streamState.stages.length > 0 ? (
            <AgentStepsLog
              collapseOnComplete
              defaultExpanded={isStreaming}
              statusLabel={t("ask.stageProgressTitle")}
              steps={streamState.stages}
              variant="embedded"
            />
          ) : null}
          {streamState.fallbackMode && !streamState.answerText ? <p className="text-xs text-muted-foreground">{t("ask.offlineTip")}</p> : null}
          {streamState.phase === "error" ? (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
              <DangerCircleIcon className="mt-0.5 size-4 shrink-0" /><span>{t("ask.errorPrefix")}{streamState.error}</span>
            </div>
          ) : null}
          {streamState.answerText || citedCardItems.length > 0 ? (
            <CitedAnswerCard answer={streamState.answerText} citations={citedCardItems} defaultExpandedIndex={citedCardItems.length > 0 ? 0 : null} onOpenSource={props.onOpenCitation} streaming={isStreaming} />
          ) : null}
          {!streamState.answerText && citedCardItems.length === 0 && !isStreaming && streamState.phase !== "error" ? (
            <p className="text-xs text-muted-foreground">{t("ask.noCitations")}</p>
          ) : null}
          {!isStreaming && streamState.answerText.trim().length > 0 ? <AskAnswerActionBar {...props} /> : null}
        </div>
      )}
    </ScrollArea>
  );
}
