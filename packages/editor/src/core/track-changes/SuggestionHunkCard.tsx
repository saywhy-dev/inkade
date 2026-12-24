"use client";

import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  SuggestionDecision,
  SuggestionHunk,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChatPlusIcon, CheckIcon, ChevronDownIcon, CloseIcon, SendIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import {
  Badge,
  Button,
  cn,
  GridDisclosure,
  Input,
} from "@inkade/ui";
import Markdown from "react-markdown";
import {
  AgentMentionInlineMenu,
  AgentMentionPickerTriggerButton,
  AgentMentionSelectedPill,
} from "../MarginaliaReplyParts.tsx";
import { useAgentMentionComposer } from "../useAgentMentionComposer.ts";
import {
  createInkadeMarkdownUrlTransform,
  createInkadeRehypePlugins,
  createInkadeRemarkPlugins,
} from "../markdown-pipeline.ts";

const HUNK_REMARK_PLUGINS = createInkadeRemarkPlugins({
  includeMath: true,
  includeInkadeSyntax: true,
});
const HUNK_REHYPE_PLUGINS = createInkadeRehypePlugins({
  includeSlug: false,
  includeMath: true,
});
const HUNK_URL_TRANSFORM = createInkadeMarkdownUrlTransform({ allowInkadeSchemes: true });

export type SuggestionViewMode = "annotated" | "clean" | "source";

export interface SuggestionHunkCardProps {
  readonly hunk: SuggestionHunk;
  readonly decision: SuggestionDecision;
  readonly isActive: boolean;
  readonly isCommenting: boolean;
  readonly commentDraft: string;
  readonly hasCommentHandler: boolean;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly onlineBridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly viewMode?: SuggestionViewMode | undefined;
  readonly deletedExpanded?: boolean | undefined;
  readonly onToggleDeleted?: (() => void) | undefined;
  readonly onSelect: () => void;
  readonly onDecision: (decision: SuggestionDecision) => void;
  readonly onToggleComment: () => void;
  readonly onCommentDraftChange: (value: string) => void;
  readonly onSubmitComment: () => void;
  readonly setCardRef: (el: HTMLDivElement | null) => void;
}

function deletedLineCount(hunk: SuggestionHunk): number {
  const text = hunk.oldText.trim();
  if (!text) return 0;
  return text.split("\n").filter((line) => line.trim().length > 0).length;
}

/**
 * Compact deletion capsule. Collapsed by default it shows a one-line hint plus the first deleted
 * line; hover (title) or click reveals the full original sentence in a rendered Markdown block.
 */
function DeletionCapsule({
  hunk,
  expanded,
  onToggle,
}: {
  readonly hunk: SuggestionHunk;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!hunk.oldText.trim()) return null;
  const count = deletedLineCount(hunk);
  const preview = hunk.oldText.trim().split("\n")[0] ?? "";

  return (
    <button
      aria-expanded={expanded}
      className="my-1 flex w-full max-w-full cursor-pointer items-start gap-1.5 rounded-md border border-destructive/25 bg-destructive/6 px-2 py-1 text-left text-xs text-destructive-text transition-colors hover:bg-destructive/12"
      data-hunk-deleted={expanded ? "expanded" : "collapsed"}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      title={t("reader.expandDeletedText")}
      type="button"
    >
      <ChevronDownIcon
        className={cn("mt-0.5 size-3 shrink-0 transition-transform", expanded && "rotate-180")}
      />
      <span className="min-w-0 flex-1">
        <span className="mr-1.5 font-medium">{t("reader.deletedLinesLabel", { count })}</span>
        {expanded ? (
          <span className="inkade-prose block break-words text-[0.9em]" data-hunk-deleted-body>
            <Markdown
              rehypePlugins={HUNK_REHYPE_PLUGINS}
              remarkPlugins={HUNK_REMARK_PLUGINS}
              urlTransform={HUNK_URL_TRANSFORM}
            >
              {hunk.oldText}
            </Markdown>
          </span>
        ) : (
          <del className="inkade-suggestion-del line-clamp-1 break-words">{preview}</del>
        )}
      </span>
    </button>
  );
}

/** Word-level source rendering used by the "source comparison" mode. */
function SourceTokens({ hunk }: { readonly hunk: SuggestionHunk }): React.ReactElement {
  return (
    <div className="whitespace-pre-wrap break-words font-mono text-[0.9em] leading-relaxed">
      {hunk.tokens.map((tok, tokIdx) => {
        if (tok.kind === "equal") return <span key={tokIdx}>{tok.text}</span>;
        if (tok.kind === "insert") {
          return (
            <ins className="inkade-suggestion-ins no-underline" key={tokIdx}>
              {tok.text}
            </ins>
          );
        }
        return (
          <del className="inkade-suggestion-del" key={tokIdx}>
            {tok.text}
          </del>
        );
      })}
    </div>
  );
}

/**
 * Prose-first hunk review card. In annotated mode inserted text is rendered as readable Markdown
 * typography with deletions collapsed into an expandable capsule; clean mode shows the decided
 * plain result; source mode keeps the original token-level +/- comparison.
 */
export function SuggestionHunkCard({
  hunk,
  decision,
  isActive,
  isCommenting,
  commentDraft,
  hasCommentHandler,
  bindings = [],
  onlineBridgeSessions = [],
  viewMode = "annotated",
  deletedExpanded = false,
  onToggleDeleted,
  onSelect,
  onDecision,
  onToggleComment,
  onCommentDraftChange,
  onSubmitComment,
  setCardRef,
}: SuggestionHunkCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [localDeletedExpanded, setLocalDeletedExpanded] = useState(false);
  const {
    mentionCandidates,
    filteredMentionCandidates,
    selectedMentionCandidate,
    mentionPickerOpen,
    setMentionPickerOpen,
    showMentionMenu,
    hasAgentSurface,
    handleSelectMentionCandidate,
    clearMentionSelection,
  } = useAgentMentionComposer({
    draft: commentDraft,
    onDraftChange: onCommentDraftChange,
    bindings,
    onlineBridgeSessions,
  });
  const isSource = viewMode === "source";
  const showCapsule = viewMode === "annotated" && decision === "pending";
  const expanded = deletedExpanded || localDeletedExpanded;

  const toggleDeleted = (): void => {
    if (onToggleDeleted) {
      onToggleDeleted();
      return;
    }
    setLocalDeletedExpanded((prev) => !prev);
  };

  return (
    <div
      className={cn(
        "group relative my-3 overflow-hidden rounded-lg border border-border/75 px-3.5 py-3 transition-colors duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
        decision === "accepted" && "border-success/30 bg-success/8",
        decision === "rejected" && "border-destructive/25 bg-destructive/7 opacity-80",
        decision === "pending" && "bg-muted/35",
        isActive && "ring-1 ring-primary/45",
      )}
      data-hunk-active={isActive ? "true" : undefined}
      data-hunk-decision={decision}
      data-hunk-id={hunk.id}
      onClick={onSelect}
      ref={setCardRef}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Badge
            size="sm"
            variant={
              decision === "accepted"
                ? "success"
                : decision === "rejected"
                  ? "error"
                  : "warning"
            }
          >
            {decision === "accepted"
              ? t("reader.acceptedLabel")
              : decision === "rejected"
                ? t("reader.rejectedLabel")
                : `#${hunk.index + 1}`}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <Button
            aria-pressed={decision === "accepted"}
            onClick={(e) => {
              e.stopPropagation();
              onDecision("accepted");
            }}
            size="xs"
            variant={decision === "accepted" ? "default" : "outline"}
          >
            <CheckIcon />
            {t("reader.acceptHunk")}
          </Button>
          <Button
            aria-pressed={decision === "rejected"}
            onClick={(e) => {
              e.stopPropagation();
              onDecision("rejected");
            }}
            size="xs"
            variant={decision === "rejected" ? "destructive" : "ghost"}
          >
            <CloseIcon />
            {t("reader.rejectHunk")}
          </Button>
          {hasCommentHandler && (
            <Button
              aria-pressed={isCommenting}
              onClick={(e) => {
                e.stopPropagation();
                onToggleComment();
              }}
              size="xs"
              variant="ghost"
            >
              <ChatPlusIcon />
              {t("reader.commentRework")}
            </Button>
          )}
        </div>
      </div>

      {isSource ? (
        <SourceTokens hunk={hunk} />
      ) : decision === "accepted" ? (
        <div className="inkade-prose text-[0.95rem] leading-relaxed">
          <Markdown
            rehypePlugins={HUNK_REHYPE_PLUGINS}
            remarkPlugins={HUNK_REMARK_PLUGINS}
            urlTransform={HUNK_URL_TRANSFORM}
          >
            {hunk.newText || "—"}
          </Markdown>
        </div>
      ) : decision === "rejected" ? (
        <div className="inkade-prose text-[0.95rem] leading-relaxed">
          <Markdown
            rehypePlugins={HUNK_REHYPE_PLUGINS}
            remarkPlugins={HUNK_REMARK_PLUGINS}
            urlTransform={HUNK_URL_TRANSFORM}
          >
            {hunk.oldText || "—"}
          </Markdown>
        </div>
      ) : (
        <>
          <div className="inkade-prose text-[0.95rem] leading-relaxed">
            <ins className="inkade-suggestion-ins block border-b-0! bg-transparent! p-0! text-inherit no-underline">
              <Markdown
                rehypePlugins={HUNK_REHYPE_PLUGINS}
                remarkPlugins={HUNK_REMARK_PLUGINS}
                urlTransform={HUNK_URL_TRANSFORM}
              >
                {hunk.newText || "—"}
              </Markdown>
            </ins>
          </div>
          {showCapsule ? (
            <DeletionCapsule expanded={expanded} hunk={hunk} onToggle={toggleDeleted} />
          ) : null}
        </>
      )}

      <GridDisclosure open={isCommenting}>
        <div className="pt-3" onClick={(e) => e.stopPropagation()}>
          <form
            className="flex flex-col gap-2 border-t pt-2.5"
            key={isCommenting ? "inline-rework-open" : "inline-rework-closed"}
            onSubmit={(e) => {
              e.preventDefault();
              clearMentionSelection();
              onSubmitComment();
            }}
          >
            <div className="flex items-center gap-2">
              <Input
                autoFocus={isCommenting}
                className="flex-1"
                onChange={(e) => onCommentDraftChange(e.target.value)}
                placeholder={
                  hasAgentSurface
                    ? t("reader.reworkPlaceholder")
                    : t("diff.reworkPlaceholder")
                }
                size="sm"
                value={commentDraft}
              />
              {mentionCandidates.length > 0 && (
                <AgentMentionPickerTriggerButton
                  onToggle={() => setMentionPickerOpen((prev) => !prev)}
                  open={mentionPickerOpen}
                  testId={`suggestion-mention-trigger-${hunk.id}`}
                />
              )}
              <Button size="sm" type="submit">
                <SendIcon />
                {hasAgentSurface ? t("reader.sendReworkToAde") : t("diff.sendRework")}
              </Button>
            </div>
            {showMentionMenu && (
              <AgentMentionInlineMenu
                candidates={filteredMentionCandidates}
                onSelectCandidate={handleSelectMentionCandidate}
              />
            )}
            {selectedMentionCandidate && (
              <AgentMentionSelectedPill
                candidate={selectedMentionCandidate}
                onClear={clearMentionSelection}
              />
            )}
          </form>
        </div>
      </GridDisclosure>
    </div>
  );
}
