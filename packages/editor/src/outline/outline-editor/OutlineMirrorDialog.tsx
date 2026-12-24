"use client";

import type { DocumentId, OutlineNode, OutlineNodeId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { RepeatIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useState } from "react";
import {
  Button,
  cn,
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  isImeReactKeyEvent,
  resolveUserFacingError,
  ScrollArea,
} from "@inkade/ui";
import type { ProseMirrorWorkspaceDocSummary, WorkspaceOutlineSearchMatch } from "./types.ts";
import { DOCUMENT_KINDS } from "@inkade/core/pure";

export type OutlineMirrorDialogState =
  | { readonly mode: "push"; readonly sourceNode: OutlineNode }
  | { readonly mode: "pull"; readonly insertAfterNodeId?: OutlineNodeId | undefined };

export interface OutlineMirrorDialogProps {
  readonly state: OutlineMirrorDialogState | null;
  readonly currentDocumentId: DocumentId;
  readonly workspaceDocs: readonly ProseMirrorWorkspaceDocSummary[];
  readonly localNodes: readonly OutlineNode[];
  readonly onSearchWorkspaceNodes?:
    | ((query: string) => Promise<readonly WorkspaceOutlineSearchMatch[]>)
    | undefined;
  readonly onConfirmPushMirror: (
    sourceNode: OutlineNode,
    targetDocumentId: DocumentId,
  ) => Promise<void>;
  readonly onConfirmPullMirror: (match: WorkspaceOutlineSearchMatch) => Promise<void>;
  readonly onClose: () => void;
}

type PullSearchState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "success"; readonly matches: readonly WorkspaceOutlineSearchMatch[] }
  | { readonly kind: "error" };

function OutlineMirrorPickerList({
  state,
  outlineDocs,
  matches,
  searching,
  searchError,
  submitting,
  clampedSelectedIdx,
  onSelectIndex,
  onHoverIndex,
}: {
  readonly state: OutlineMirrorDialogState;
  readonly outlineDocs: readonly ProseMirrorWorkspaceDocSummary[];
  readonly matches: readonly WorkspaceOutlineSearchMatch[];
  readonly searching: boolean;
  readonly searchError: boolean;
  readonly submitting: boolean;
  readonly clampedSelectedIdx: number;
  readonly onSelectIndex: (idx: number) => void;
  readonly onHoverIndex: (idx: number) => void;
}): React.ReactNode {
  const { t } = useInkadeTranslation();
  if (state.mode === "push") {
    if (outlineDocs.length === 0) {
      return (
        <p className="px-3 py-4 text-center text-xs text-muted-foreground">
          {t("mirrorNode.mirrorPickerEmpty")}
        </p>
      );
    }
    return outlineDocs.map((doc, idx) => (
      <button
        aria-selected={idx === clampedSelectedIdx}
        className={cn(
          "flex cursor-pointer items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-xs transition-colors",
          idx === clampedSelectedIdx ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
        )}
        data-active={idx === clampedSelectedIdx ? "true" : undefined}
        disabled={submitting}
        key={doc.id}
        onClick={() => onSelectIndex(idx)}
        onMouseEnter={() => onHoverIndex(idx)}
        role="option"
        type="button"
      >
        <span className="truncate font-medium text-foreground">{doc.title}</span>
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
          {doc.slug}
        </span>
      </button>
    ));
  }
  if (searching) {
    return (
      <p className="px-3 py-4 text-center text-xs text-muted-foreground">
        {t("common.loading")}
      </p>
    );
  }
  if (searchError) {
    return (
      <p className="px-3 py-4 text-center text-xs text-destructive-text">
        {t("common.errorTitle")} · {t("common.pleaseRetry")}
      </p>
    );
  }
  if (matches.length === 0) {
    return (
      <p className="px-3 py-4 text-center text-xs text-muted-foreground">
        {t("mirrorNode.mirrorPickerEmpty")}
      </p>
    );
  }
  return matches.map((m, idx) => (
    <button
      aria-selected={idx === clampedSelectedIdx}
      className={cn(
        "flex cursor-pointer flex-col gap-0.5 rounded-md px-3 py-2 text-left text-xs transition-colors",
        idx === clampedSelectedIdx ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
      )}
      data-active={idx === clampedSelectedIdx ? "true" : undefined}
      disabled={submitting}
      key={m.node.id}
      onClick={() => onSelectIndex(idx)}
      onMouseEnter={() => onHoverIndex(idx)}
      role="option"
      type="button"
    >
      <span className="truncate font-medium text-foreground">
        {m.node.contentText || m.node.contentMarkdown}
      </span>
      <span className="truncate text-[11px] text-muted-foreground">
        {m.documentTitle}
      </span>
    </button>
  ));
}

function OutlineMirrorDialogBody({
  state,
  currentDocumentId,
  workspaceDocs,
  localNodes,
  onSearchWorkspaceNodes,
  onConfirmPushMirror,
  onConfirmPullMirror,
  onClose,
}: Omit<OutlineMirrorDialogProps, "state"> & {
  readonly state: OutlineMirrorDialogState;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [query, setQuery] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [searchState, setSearchState] = useState<PullSearchState>({ kind: "idle" });
  const [selectedIndex, setSelectedIndex] = useState(0);

  const trimmedQuery = query.trim();

  useEffect(() => {
    if (state.mode !== "pull" || !onSearchWorkspaceNodes) return;

    let cancelled = false;
    setSearchState({ kind: "loading" });
    const timer = setTimeout(() => {
      void onSearchWorkspaceNodes(trimmedQuery)
        .then((res) => {
          if (!cancelled) setSearchState({ kind: "success", matches: res });
        })
        .catch((err) => {
          console.error("[OutlineMirrorDialog] workspace node search failed:", err);
          if (!cancelled) setSearchState({ kind: "error" });
        });
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [onSearchWorkspaceNodes, state.mode, trimmedQuery]);

  const localPullMatches: readonly WorkspaceOutlineSearchMatch[] =
    state.mode === "pull" && !onSearchWorkspaceNodes
      ? localNodes
          .filter(
            (n) =>
              n.deletedAt === null &&
              (!trimmedQuery || n.contentText.toLowerCase().includes(trimmedQuery.toLowerCase())),
          )
          .slice(0, 20)
          .map((node) => ({
            node,
            documentId: currentDocumentId,
            documentTitle: t("outline.defaultTitle"),
          }))
      : [];

  let matches: readonly WorkspaceOutlineSearchMatch[] = [];
  if (state.mode === "pull") {
    if (!onSearchWorkspaceNodes) {
      matches = localPullMatches;
    } else if (searchState.kind === "success") {
      matches = searchState.matches;
    }
  }
  const searching = state.mode === "pull" && Boolean(onSearchWorkspaceNodes) && searchState.kind === "loading";
  const searchError = state.mode === "pull" && Boolean(onSearchWorkspaceNodes) && searchState.kind === "error";

  const outlineDocs = workspaceDocs.filter(
    (d) =>
      d.kind === DOCUMENT_KINDS.byKey.Outline &&
      d.id !== currentDocumentId &&
      (!trimmedQuery || d.title.toLowerCase().includes(trimmedQuery.toLowerCase())),
  );

  const activeListCount = state.mode === "push" ? outlineDocs.length : matches.length;
  const clampedSelectedIdx =
    activeListCount > 0 ? Math.max(0, Math.min(selectedIndex, activeListCount - 1)) : -1;

  const handleMirrorSubmitError = (err: unknown): void => {
    setSubmitting(false);
    setSubmitError(resolveUserFacingError(err, { isWriteOperation: true }).description);
  };

  const confirmSelectedIndex = (idx: number): void => {
    if (submitting || idx < 0) return;
    let actionPromise: Promise<void> | null = null;
    if (state.mode === "push") {
      const targetDoc = outlineDocs[idx];
      if (targetDoc) actionPromise = onConfirmPushMirror(state.sourceNode, targetDoc.id);
    } else {
      const targetMatch = matches[idx];
      if (targetMatch) actionPromise = onConfirmPullMirror(targetMatch);
    }
    if (!actionPromise) return;
    setSubmitting(true);
    setSubmitError(null);
    void actionPromise
      .then(() => {
        setSubmitting(false);
        onClose();
      })
      .catch((err: unknown) => handleMirrorSubmitError(err));
  };

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RepeatIcon className="size-4 text-info-text" />
            <span>{t("mirrorNode.mirrorPickerTitle")}</span>
          </DialogTitle>
        </DialogHeader>

        <DialogPanel className="flex flex-col gap-3">
          {state.mode === "push" ? (
            <>
              <div className="rounded-md border border-border/70 bg-muted/40 px-3 py-2 text-xs text-foreground">
                {state.sourceNode.contentText || state.sourceNode.contentMarkdown}
              </div>
              <p className="text-xs text-muted-foreground">
                {t("mirrorNode.mirrorPickerTargetDocLabel")}
              </p>
            </>
          ) : null}

          <Input
            autoFocus
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
              setSubmitError(null);
            }}
            onKeyDown={(e) => {
              if (isImeReactKeyEvent(e)) return;
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
                return;
              }
              if (activeListCount === 0) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIndex((prev) => (prev + 1) % activeListCount);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIndex((prev) => (prev - 1 + activeListCount) % activeListCount);
              } else if (e.key === "Home") {
                e.preventDefault();
                setSelectedIndex(0);
              } else if (e.key === "End") {
                e.preventDefault();
                setSelectedIndex(activeListCount - 1);
              } else if (e.key === "Enter" && clampedSelectedIdx >= 0) {
                e.preventDefault();
                confirmSelectedIndex(clampedSelectedIdx);
              }
            }}
            placeholder={t("mirrorNode.mirrorPickerSearchPlaceholder")}
            size="sm"
            startAddon={<SearchIcon />}
            value={query}
          />

          {submitError ? (
            <p className="rounded-md border border-destructive-border bg-destructive-subtle px-3 py-2 text-xs text-destructive-text" data-testid="mirror-dialog-error" role="alert">
              {submitError}
            </p>
          ) : null}

          <ScrollArea className="max-h-64 rounded-lg border border-border/70" lockAxis="x">
            <div
              aria-label={t("mirrorNode.mirrorPickerTitle")}
              className="flex flex-col divide-y divide-border/50 p-1"
              role="listbox"
            >
              <OutlineMirrorPickerList
                clampedSelectedIdx={clampedSelectedIdx}
                matches={matches}
                onHoverIndex={setSelectedIndex}
                onSelectIndex={confirmSelectedIndex}
                outlineDocs={outlineDocs}
                searchError={searchError}
                searching={searching}
                state={state}
                submitting={submitting}
              />
            </div>
          </ScrollArea>
        </DialogPanel>

        <DialogFooter className="items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">
            {submitting ? t("mirrorNode.mirrorPickerCreating") : t("outline.mirrorDialogHint")}
          </span>
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            {t("common.cancel")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function OutlineMirrorDialog(props: OutlineMirrorDialogProps): React.ReactElement | null {
  if (!props.state) return null;
  const resetKey =
    props.state.mode === "push"
      ? `push:${props.state.sourceNode.id}`
      : `pull:${props.state.insertAfterNodeId ?? ""}`;
  return <OutlineMirrorDialogBody key={resetKey} {...props} state={props.state} />;
}
