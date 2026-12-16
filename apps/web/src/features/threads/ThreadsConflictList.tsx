import { asDocumentId, type DocumentSummary, type ThreadConflictItem } from "@inkade/core";
import {
  Badge,
  Button,
  cn,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@inkade/ui";
import { GitDiffIcon, ShieldCheckIcon } from "@inkade/ui/icons";
import type React from "react";
import { CONFLICT_SCOPE_LABEL_KEYS } from "../shared/conflict-presenters.ts";
import { openConflictTarget } from "./thread-projections.ts";
import { ThreadBindingCard } from "./ThreadBindingCard.tsx";
import type { ThreadsWorkspaceState } from "./useThreadsWorkspace.ts";

function ConflictSectionActions({
  conflict,
  targetDoc,
  isDelegateRace,
  state,
}: {
  readonly conflict: ThreadConflictItem;
  readonly targetDoc: DocumentSummary | undefined;
  readonly isDelegateRace: boolean;
  readonly state: ThreadsWorkspaceState;
}): React.ReactElement {
  const { t, navigation, isReadOnly, cancelBindingMutation, releaseBindingMutation } = state;
  const latestCancelable = [...conflict.bindings].reverse().find((b) => b.cancelRequestedAt === null);
  const openTargetLabel =
    conflict.target.entityType === "task"
      ? t("agentControl.threadsOpenTask")
      : conflict.target.entityType === "project"
        ? t("agentControl.threadsOpenProject")
        : t("agentControl.threadsCompareDoc");

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
      {!isReadOnly && isDelegateRace && latestCancelable ? (
        <>
          <Button
            data-testid="conflict-cancel-delegation-btn"
            disabled={cancelBindingMutation.isPending}
            onClick={() => cancelBindingMutation.mutate(latestCancelable.id)}
            size="xs"
            variant="destructive-outline"
          >
            {t("agentControl.conflictCancelDelegation")}
          </Button>
          <Button
            data-testid="conflict-release-lease-btn"
            disabled={releaseBindingMutation.isPending}
            onClick={() => releaseBindingMutation.mutate(latestCancelable.id)}
            size="xs"
            variant="outline"
          >
            {t("agentControl.conflictReleaseLease")}
          </Button>
        </>
      ) : null}
      {targetDoc?.dailyDate && conflict.nodeId ? (
        <Button
          onClick={() => navigation.openDaily(targetDoc.dailyDate!, { nodeId: conflict.nodeId! })}
          size="xs"
          variant="outline"
        >
          {t("agentControl.threadsFocusNode")}
        </Button>
      ) : null}
      <Button
        onClick={() => openConflictTarget(conflict.target, conflict.nodeId, navigation)}
        size="xs"
        variant="outline"
      >
        <GitDiffIcon className="size-3.5" />
        <span>{openTargetLabel}</span>
      </Button>
    </div>
  );
}

function ThreadsConflictSection({
  conflict,
  state,
}: {
  readonly conflict: ThreadConflictItem;
  readonly state: ThreadsWorkspaceState;
}): React.ReactElement {
  const { t, docMap, entityTitlesByKey } = state;
  const targetDoc =
    conflict.target.entityType === "document"
      ? docMap.get(asDocumentId(conflict.target.entityId))
      : undefined;
  const targetTitle =
    conflict.bindings.find((b) => b.targetTitle)?.targetTitle ??
    entityTitlesByKey.get(conflict.entityKey) ??
    targetDoc?.title ??
    conflict.target.entityId;
  const isDelegateRace = conflict.scope === "delegate_race";

  return (
    <section
      className="flex flex-col gap-3"
      data-conflict-scope={conflict.scope}
      data-testid="threads-conflict-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              "size-2 shrink-0 rounded-full",
              isDelegateRace ? "bg-destructive" : "bg-warning",
            )}
          />
          <h2 className="truncate text-sm font-semibold text-foreground">{targetTitle}</h2>
          <Badge size="sm" variant={isDelegateRace ? "error" : "warning"}>
            {t(CONFLICT_SCOPE_LABEL_KEYS[conflict.scope])}
          </Badge>
        </div>

        <ConflictSectionActions
          conflict={conflict}
          isDelegateRace={isDelegateRace}
          state={state}
          targetDoc={targetDoc}
        />
      </div>

      <div className={cn("grid grid-cols-1 gap-3", conflict.bindings.length > 1 && "md:grid-cols-2")}>
        {conflict.bindings.map((binding) => (
          <ThreadBindingCard binding={binding} key={binding.id} state={state} />
        ))}
      </div>
    </section>
  );
}

export function ThreadsConflictList({
  state,
}: {
  readonly state: ThreadsWorkspaceState;
}): React.ReactElement {
  const { t, filteredConflicts } = state;

  if (filteredConflicts.length === 0) {
    return (
      <Empty className="py-8" density="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ShieldCheckIcon />
          </EmptyMedia>
          <EmptyTitle>{t("agentControl.threadsConflictEmptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("agentControl.threadsConflictEmptyDesc")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {filteredConflicts.map((conflict) => (
        <ThreadsConflictSection
          conflict={conflict}
          key={`${conflict.entityKey}:${conflict.nodeId ?? conflict.scope}`}
          state={state}
        />
      ))}
    </div>
  );
}
