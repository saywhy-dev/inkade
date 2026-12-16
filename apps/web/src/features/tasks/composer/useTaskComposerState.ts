import {
  parseQuickTaskSyntax,
  type ResolvedTaskCreateIntent,
  type TaskCreateContextDefaults,
  type TaskCreateIntentFields,
} from "@inkade/core";
import type { ButtonSize, InputSize } from "@inkade/ui";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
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

/** `SelectTrigger` has no `xs` tier; `sm` (h-8 / sm:h-7) is the only tier that matches `sm` controls. */
export const TASK_COMPOSER_SELECT_SIZE = "sm" as const;

export interface TaskComposerSubmitPayload {
  readonly rawText: string;
  readonly intent: ResolvedTaskCreateIntent;
  readonly fields: TaskCreateIntentFields;
  readonly descriptionMarkdown: string;
  readonly dismissedTokenIds: readonly string[];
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
  readonly handleTitleKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  readonly handleDescriptionKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly handleSubmit: (event?: { preventDefault: () => void }) => void;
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
    setNotesOpen(initialNotesOpen);
    setExplicitOverrides({});
    setDismissedTokenIds([]);
  }, [initialNotesOpen]);

  const canSubmit =
    rawText.trim().length > 0 && !disabled && !isPending && !isSubmitting;

  const handleSubmit = useCallback(
    (event?: { preventDefault: () => void }) => {
      event?.preventDefault();
      const trimmed = rawText.trim();
      if (!trimmed || disabled || isPending || isSubmitting) return;
      setIsSubmitting(true);
      void (async () => {
        try {
          await onSubmit({
            rawText: trimmed,
            intent,
            fields: intent.fields,
            descriptionMarkdown: description.trim(),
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
      description,
      disabled,
      dismissedTokenIds,
      inputRef,
      intent,
      isPending,
      isSubmitting,
      onSubmit,
      rawText,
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

  const handleDescriptionKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (isImeReactKeyEvent(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setNotesOpen(false);
      }
    },
    [],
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
    handleTitleKeyDown,
    handleDescriptionKeyDown,
    handleSubmit,
    cancel,
    reset,
  };
}
