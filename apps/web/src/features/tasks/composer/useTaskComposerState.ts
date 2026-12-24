import {
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS,
  TASK_PRIORITIES,
  type ResolvedTaskCreateIntent,
  type TaskCreateContextDefaults,
  type TaskCreateIntentFields,
} from "@inkade/core";
import { parseQuickTaskSyntax } from "@inkade/core/schedule-runtime";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import type { ButtonSize, InputSize } from "@inkade/ui";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { QuickCapturePrefill } from "../../../components/quick-capture/quick-capture-types.ts";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";
import { resolveTaskComposerIntent } from "./task-composer-intent.ts";

/** Single vertical control tier: `sm` controls (32px/28px) or `xs` controls (28px/24px). */
export type TaskComposerSize = "sm" | "xs";

/** Vertical control tiers shared by the title input, inline selects, and every button. */
export const TASK_COMPOSER_CONTROL_SIZES: Readonly<
  Record<TaskComposerSize, { readonly input: InputSize; readonly button: ButtonSize; readonly iconButton: ButtonSize }>
> = {
  sm: { input: "sm", button: "sm", iconButton: "icon-sm" },
  xs: { input: "xs", button: "xs", iconButton: "icon-xs" },
};

export interface TaskComposerSubmitPayload {
  readonly rawText: string;
  readonly intent: ResolvedTaskCreateIntent;
  readonly fields: TaskCreateIntentFields;
  readonly descriptionMarkdown: string;
  readonly dismissedTokenIds: readonly string[];
}

export interface TaskComposerExpandPayload extends TaskComposerSubmitPayload {
  readonly prefill: QuickCapturePrefill;
}

export interface UseTaskComposerStateOptions {
  readonly referenceDate: string;
  readonly contextDefaults?: Partial<TaskCreateContextDefaults> | undefined;
  readonly initialRawText?: string | undefined;
  readonly initialNotesOpen?: boolean | undefined;
  readonly isPending?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onSubmit: (payload: TaskComposerSubmitPayload) => void | Promise<void>;
  readonly onCancel?: (() => void) | undefined;
  /** Optional external ref so surfaces can focus the composer (`N` shortcut, command palette). */
  readonly inputRef?: React.RefObject<HTMLInputElement | null> | undefined;
}

export interface TaskComposerState {
  readonly rawText: string;
  readonly setRawText: (next: string) => void;
  readonly description: string;
  readonly setDescription: (next: string) => void;
  readonly notesOpen: boolean;
  readonly toggleNotes: () => void;
  readonly explicitOverrides: Partial<TaskCreateContextDefaults>;
  readonly patchOverrides: (patch: Partial<TaskCreateContextDefaults>) => void;
  readonly dismissedTokenIds: readonly string[];
  readonly dismissToken: (tokenId: string) => void;
  readonly restoreToken: (tokenId: string) => void;
  readonly intent: ResolvedTaskCreateIntent;
  readonly canSubmit: boolean;
  readonly isSubmitting: boolean;
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly notesComposerRef: React.RefObject<RichMarkdownComposerHandle | null>;
  readonly handleTitleKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  readonly handleNotesCancel: () => void;
  readonly handleSubmit: (
    event?: { preventDefault: () => void },
    descriptionOverride?: string,
  ) => void;
  readonly buildExpandPayload: () => TaskComposerExpandPayload;
  readonly cancel: () => void;
  readonly reset: () => void;
}

function addTokenId(previous: readonly string[], tokenId: string): readonly string[] {
  return previous.includes(tokenId) ? previous : [...previous, tokenId];
}

/**
 * Owns every composer concern that is shared by the inline, popover, and modal form factors:
 * live quick-syntax intent, dismissible token IDs, notes, explicit overrides, and the keyboard
 * contract (CJK IME safe `Enter`, `Shift+Enter` notes, `Esc` cancel).
 */
export function useTaskComposerState(options: UseTaskComposerStateOptions): TaskComposerState {
  const {
    referenceDate,
    contextDefaults,
    initialRawText = "",
    initialNotesOpen = false,
    isPending = false,
    disabled = false,
    onSubmit,
    onCancel,
    inputRef: externalInputRef,
  } = options;
  const [rawText, setRawTextState] = useState(initialRawText);
  const [description, setDescriptionState] = useState("");
  const [notesOpen, setNotesOpen] = useState(initialNotesOpen);
  const [explicitOverrides, setExplicitOverrides] = useState<Partial<TaskCreateContextDefaults>>({});
  const [dismissedTokenIds, setDismissedTokenIds] = useState<readonly string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const fallbackInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = externalInputRef ?? fallbackInputRef;
  const notesComposerRef = useRef<RichMarkdownComposerHandle | null>(null);

  const intent = useMemo(
    () =>
      resolveTaskComposerIntent({
        rawText,
        referenceDate,
        ...(contextDefaults !== undefined ? { contextDefaults } : {}),
        ...(Object.keys(explicitOverrides).length > 0 ? { explicitOverrides } : {}),
        ...(dismissedTokenIds.length > 0 ? { dismissedTokenIds } : {}),
      }),
    [contextDefaults, dismissedTokenIds, explicitOverrides, rawText, referenceDate],
  );

  const setRawText = useCallback(
    (next: string) => {
      setRawTextState(next);
      setDismissedTokenIds((previous) => {
        if (previous.length === 0) return previous;
        // Token IDs are `kind:start:end`, so they survive only while the phrase keeps its span.
        const liveIds = new Set(
          parseQuickTaskSyntax(next, new Date(`${referenceDate}T12:00:00`)).tokens.map(
            (token) => token.id,
          ),
        );
        const kept = previous.filter((tokenId) => liveIds.has(tokenId));
        return kept.length === previous.length ? previous : kept;
      });
    },
    [referenceDate],
  );

  const toggleNotes = useCallback(() => setNotesOpen((previous) => !previous), []);

  const patchOverrides = useCallback((patch: Partial<TaskCreateContextDefaults>) => {
    setExplicitOverrides((previous) => ({ ...previous, ...patch }));
  }, []);

  const dismissToken = useCallback((tokenId: string) => {
    setDismissedTokenIds((previous) => addTokenId(previous, tokenId));
  }, []);

  const restoreToken = useCallback((tokenId: string) => {
    setDismissedTokenIds((previous) => previous.filter((entry) => entry !== tokenId));
  }, []);

  const reset = useCallback(() => {
    setRawTextState("");
    setDescriptionState("");
    notesComposerRef.current?.clear();
    setNotesOpen(initialNotesOpen);
    setExplicitOverrides({});
    setDismissedTokenIds([]);
  }, [initialNotesOpen]);

  const readLiveDescription = useCallback(
    (override?: string): string => {
      if (override !== undefined) return override.trim();
      const flushed = notesComposerRef.current?.flushMarkdown();
      return flushed !== undefined ? flushed.trim() : description.trim();
    },
    [description],
  );

  const buildExpandPayload = useCallback((): TaskComposerExpandPayload => {
    const trimmedRaw = rawText.trim();
    const liveDescription = readLiveDescription();
    const resolvedDate = intent.fields.scheduledDate;
    const isUnscheduled =
      resolvedDate === null &&
      (explicitOverrides.scheduledDate === null || contextDefaults?.scheduledDate === null);
    const prefill: QuickCapturePrefill = {
      intent: QUICK_CAPTURE_INTENTS.byKey.Task,
      destination: QUICK_CAPTURE_DESTINATIONS.byKey.Space,
      ...(contextDefaults?.spaceId ? { spaceId: contextDefaults.spaceId } : {}),
      ...(intent.fields.projectId ? { projectId: intent.fields.projectId } : {}),
      ...(resolvedDate ? { scheduledDate: resolvedDate } : {}),
      ...(isUnscheduled ? { unscheduled: true } : {}),
      ...(intent.fields.scheduledSlot ? { scheduledSlot: intent.fields.scheduledSlot } : {}),
      ...(intent.fields.priority !== TASK_PRIORITIES.byKey.None
        ? { priority: intent.fields.priority }
        : {}),
      ...(trimmedRaw ? { title: trimmedRaw } : {}),
      ...(liveDescription ? { text: liveDescription } : {}),
    };
    return {
      rawText: trimmedRaw,
      intent,
      fields: intent.fields,
      descriptionMarkdown: liveDescription,
      dismissedTokenIds,
      prefill,
    };
  }, [contextDefaults, dismissedTokenIds, explicitOverrides, intent, rawText, readLiveDescription]);

  const canSubmit =
    rawText.trim().length > 0 && !disabled && !isPending && !isSubmitting;

  const handleSubmit = useCallback(
    (event?: { preventDefault: () => void }, descriptionOverride?: string) => {
      event?.preventDefault();
      const trimmed = rawText.trim();
      if (!trimmed || disabled || isPending || isSubmitting) return;
      const descriptionMarkdown = readLiveDescription(descriptionOverride);
      setIsSubmitting(true);
      void (async () => {
        try {
          await onSubmit({
            rawText: trimmed,
            intent,
            fields: intent.fields,
            descriptionMarkdown,
            dismissedTokenIds,
          });
          reset();
          // Rapid consecutive entry: keep the caret in the title field after a successful create.
          inputRef.current?.focus();
        } catch {
          // intentional-fallback: the surface already surfaced the mutation error; keep the draft
        } finally {
          setIsSubmitting(false);
        }
      })();
    },
    [
      disabled,
      dismissedTokenIds,
      inputRef,
      intent,
      isPending,
      isSubmitting,
      onSubmit,
      rawText,
      readLiveDescription,
      reset,
    ],
  );

  const cancel = useCallback(() => {
    if (notesOpen) {
      setNotesOpen(false);
      return;
    }
    onCancel?.();
  }, [notesOpen, onCancel]);

  const handleNotesCancel = useCallback(() => {
    setNotesOpen(false);
    inputRef.current?.focus();
  }, [inputRef]);

  const handleTitleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      // CJK IME: `Enter` confirms a candidate, it never submits the draft.
      if (isImeReactKeyEvent(event)) return;
      if (event.key === "Enter" && event.shiftKey) {
        event.preventDefault();
        toggleNotes();
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        handleSubmit();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    },
    [cancel, handleSubmit, toggleNotes],
  );

  return {
    rawText,
    setRawText,
    description,
    setDescription: setDescriptionState,
    notesOpen,
    toggleNotes,
    explicitOverrides,
    patchOverrides,
    dismissedTokenIds,
    dismissToken,
    restoreToken,
    intent,
    canSubmit,
    isSubmitting,
    inputRef,
    notesComposerRef,
    handleTitleKeyDown,
    handleNotesCancel,
    handleSubmit,
    buildExpandPayload,
    cancel,
    reset,
  };
}
