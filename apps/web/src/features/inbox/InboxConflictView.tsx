import {
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type AgentSteeringMode,
  type DocumentId,
  type DocumentSummary,
  type ThreadBindingId,
} from "@inkade/core";
import { ADE_STATUS_META } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, ThinkingIndicator } from "@inkade/ui";
import { ArrowLeftIcon, GitDiffIcon } from "@inkade/ui/icons";
import type React from "react";
import { ConflictRadarBanner } from "../agents/ConflictRadarBanner.tsx";
import { ThreadSteeringBar } from "../agents/ThreadSteeringBar.tsx";
import { InboxDetailShell } from "./InboxDetailShell.tsx";
import { getConflictDocumentId } from "./inbox-binding-helpers.ts";
import type { UnifiedInboxItem } from "./types.ts";

function InboxConflictThreadRow({
  binding,
  draft,
  steeringMode,
  steerPending,
  onChangeSteeringDraft,
  onToggleSteeringMode,
  onSteer,
}: {
  readonly binding: AdeThreadBinding;
  readonly draft: string;
  readonly steeringMode: AgentSteeringMode;
  readonly steerPending: boolean;
  readonly onChangeSteeringDraft: (bindingId: ThreadBindingId, text: string) => void;
  readonly onToggleSteeringMode: (bindingId: ThreadBindingId, nextMode: AgentSteeringMode) => void;
  readonly onSteer: (vars: { readonly bindingId: ThreadBindingId; readonly text: string; readonly mode: AgentSteeringMode }) => void;
}): React.ReactElement {
  const meta = ADE_STATUS_META[binding.status];
  const isRunning = binding.status === "running";
  return (
    <div className="flex flex-col gap-2 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", meta.dotClassName)} />
          <span className="truncate text-xs font-medium text-foreground">
            {binding.title || binding.externalThreadId}
          </span>
          <Badge className="uppercase" size="sm" variant="outline">
            {binding.adeKind}
          </Badge>
        </div>
        {isRunning && (
          <ThinkingIndicator showTimer size="sm" startedAt={binding.runningSince ?? binding.lastSyncedAt} />
        )}
      </div>

      {isRunning && (
        <ThreadSteeringBar
          binding={binding}
          draft={draft}
          mode={steeringMode}
          onDraftChange={(text) => onChangeSteeringDraft(binding.id, text)}
          onSubmit={onSteer}
          onToggleMode={() =>
            onToggleSteeringMode(binding.id, steeringMode === "queued" ? "interrupt" : "queued")
          }
          pending={steerPending}
          showQueuePreview={false}
          showThinkingIndicator={false}
          variant="inline"
        />
      )}
    </div>
  );
}

export function InboxConflictView({
  item,
  targetDoc,
  docTitlesRecord,
  metaControls,
  steeringDraftById,
  steeringModeById,
  steerPending,
  onBackToQueue,
  onOpenDocument,
  onOpenThreads,
  onChangeSteeringDraft,
  onToggleSteeringMode,
  onSteer,
}: {
  readonly item: Extract<UnifiedInboxItem, { kind: "conflict" }>;
  readonly targetDoc: DocumentSummary | undefined;
  readonly docTitlesRecord: Readonly<Record<string, string>>;
  readonly metaControls: React.ReactNode;
  readonly steeringDraftById: Readonly<Record<ThreadBindingId, string>>;
  readonly steeringModeById: Readonly<Record<ThreadBindingId, AgentSteeringMode>>;
  readonly steerPending: boolean;
  readonly onBackToQueue: () => void;
  readonly onOpenDocument: (docId: DocumentId) => void;
  readonly onOpenThreads: (conflictMode?: boolean) => void;
  readonly onChangeSteeringDraft: (bindingId: ThreadBindingId, text: string) => void;
  readonly onToggleSteeringMode: (bindingId: ThreadBindingId, nextMode: AgentSteeringMode) => void;
  readonly onSteer: (vars: {
    readonly bindingId: ThreadBindingId;
    readonly text: string;
    readonly mode: AgentSteeringMode;
  }) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const conflict = item.conflict;
  const conflictDocId = getConflictDocumentId(conflict);
  const conflictTitle =
    (targetDoc ? resolveDocumentDisplayTitle(targetDoc, t("common.untitled")) : null) ||
    conflict.bindings.find((b) => b.targetTitle?.trim())?.targetTitle?.trim() ||
    conflict.target.entityId;

  return (
    <InboxDetailShell
      headerLeft={
        <>
          <Button className="md:hidden" onClick={onBackToQueue} size="xs" variant="ghost">
            <ArrowLeftIcon />
            {t("inbox.backToQueue")}
          </Button>
          <Badge size="sm" variant="outline">
            {t("inbox.kindConflict")}
          </Badge>
          <span className="truncate text-sm font-medium text-foreground">{conflictTitle}</span>
        </>
      }
      headerRight={
        <>
          {metaControls}
          <span aria-hidden="true" className="mx-0.5 hidden h-3.5 w-px bg-border/70 sm:inline-block" />
          {conflictDocId ? (
            <Button
              onClick={() => onOpenDocument(conflictDocId)}
              size="xs"
              title={t("inbox.openDocForConflict")}
              variant="secondary"
            >
              <GitDiffIcon />
              <span>{t("inbox.openDocForConflict")}</span>
            </Button>
          ) : null}
          <Button
            onClick={() => onOpenThreads(true)}
            size="xs"
            title={t("inbox.openThreadsConsole")}
            variant="ghost"
          >
            <span>{t("inbox.openThreadsConsole")}</span>
          </Button>
        </>
      }
    >
      <ConflictRadarBanner
        conflicts={[conflict]}
        documentTitlesById={docTitlesRecord}
        onCompare={() => onOpenThreads(true)}
        onSelectBinding={() => {
          if (conflictDocId) onOpenDocument(conflictDocId);
          else onOpenThreads(true);
        }}
      />

      <div className="flex flex-col gap-2">
        <h2 className="text-xs font-medium text-muted-foreground">{t("inbox.conflictThreadsHeading")}</h2>
        <div className="divide-y divide-border/70 rounded-lg border border-border bg-background">
          {conflict.bindings.map((binding) => (
            <InboxConflictThreadRow
              binding={binding}
              draft={steeringDraftById[binding.id] ?? ""}
              key={binding.id}
              onChangeSteeringDraft={onChangeSteeringDraft}
              onSteer={onSteer}
              onToggleSteeringMode={onToggleSteeringMode}
              steerPending={steerPending}
              steeringMode={steeringModeById[binding.id] ?? "queued"}
            />
          ))}
        </div>
      </div>
    </InboxDetailShell>
  );
}
