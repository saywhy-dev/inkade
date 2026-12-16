import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Input } from "@inkade/ui";
import { CloseIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useRef } from "react";
import { useAppShortcut, isImeReactKeyEvent } from "../../lib/shortcuts.ts";
import { useDebouncedSearchText } from "../library/hooks/useDebouncedSearchText.ts";

export interface UseWorkspaceSearchBarOptions {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly debounceMs?: number | undefined;
  readonly slashFocus?: boolean | undefined;
  readonly inputRef?: React.RefObject<HTMLInputElement | null> | undefined;
  readonly onSlashOpen?: (() => void) | undefined;
  readonly onAfterClear?: (() => void) | undefined;
}

export interface UseWorkspaceSearchBarResult {
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly debouncedQuery: string;
  readonly handleClear: () => void;
  readonly handleKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
}

/**
 * Shared search bar state controller: `/` focus (guarded against active overlays & editable elements),
 * `Esc` clear (IME-safe), explicit clear callback, and 250ms remote query debounce.
 */
export function useWorkspaceSearchBar({
  value,
  onChange,
  debounceMs = 250,
  slashFocus = true,
  inputRef: externalRef,
  onSlashOpen,
  onAfterClear,
}: UseWorkspaceSearchBarOptions): UseWorkspaceSearchBarResult {
  const internalRef = useRef<HTMLInputElement | null>(null);
  const inputRef = externalRef ?? internalRef;
  const pendingFocusTimerRef = useRef<number | null>(null);
  const debouncedQuery = useDebouncedSearchText(value, debounceMs);

  useEffect(
    () => () => {
      if (pendingFocusTimerRef.current !== null) {
        window.clearTimeout(pendingFocusTimerRef.current);
      }
    },
    [],
  );

  const handleClear = useCallback((): void => {
    if (value.length > 0) onChange("");
    onAfterClear?.();
  }, [onAfterClear, onChange, value]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>): void => {
      if (event.key !== "Escape" || isImeReactKeyEvent(event)) return;
      if (value.length === 0 && !onAfterClear) return;
      event.preventDefault();
      event.stopPropagation();
      handleClear();
    },
    [handleClear, onAfterClear, value.length],
  );

  const focusSearchInput = useCallback((): void => {
    if (onSlashOpen) {
      onSlashOpen();
      if (pendingFocusTimerRef.current !== null) {
        window.clearTimeout(pendingFocusTimerRef.current);
      }
      pendingFocusTimerRef.current = window.setTimeout(() => {
        pendingFocusTimerRef.current = null;
        inputRef.current?.focus();
      }, 0);
      return;
    }
    inputRef.current?.focus();
  }, [inputRef, onSlashOpen]);

  useAppShortcut({
    enabled: slashFocus,
    ignoreWhenOverlayOpen: true,
    shouldHandle: (event) =>
      event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey,
    onKeyDown: (event) => {
      event.preventDefault();
      focusSearchInput();
    },
  });

  return { inputRef, debouncedQuery, handleClear, handleKeyDown };
}

export interface WorkspaceSearchInputProps {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly placeholder: string;
  readonly ariaLabel?: string | undefined;
  readonly size?: "xs" | "sm" | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
  readonly clearTestId?: string | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly slashFocus?: boolean | undefined;
  readonly debounceMs?: number | undefined;
  readonly inputRef?: React.RefObject<HTMLInputElement | null> | undefined;
  readonly showClearButtonWhenEmpty?: boolean | undefined;
  readonly onSlashOpen?: (() => void) | undefined;
  readonly onAfterClear?: (() => void) | undefined;
  readonly onDebouncedChange?: ((debounced: string) => void) | undefined;
}

/**
 * Unified workspace list search bar across Library, Inbox, Highlights, Projects, Graph, Threads, and Audit:
 * supports `/` focus, `Esc` clear, clear action button, and 250ms remote debounce hook-in.
 */
export function WorkspaceSearchInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  size = "sm",
  className,
  testId,
  clearTestId,
  autoFocus,
  slashFocus = true,
  debounceMs = 250,
  inputRef: externalRef,
  showClearButtonWhenEmpty = false,
  onSlashOpen,
  onAfterClear,
  onDebouncedChange,
}: WorkspaceSearchInputProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { inputRef, debouncedQuery, handleClear, handleKeyDown } = useWorkspaceSearchBar({
    value,
    onChange,
    debounceMs,
    slashFocus,
    inputRef: externalRef,
    onSlashOpen,
    onAfterClear,
  });

  const lastEmittedRef = useRef(debouncedQuery);
  useEffect(() => {
    if (!onDebouncedChange || debouncedQuery === lastEmittedRef.current) return;
    lastEmittedRef.current = debouncedQuery;
    onDebouncedChange(debouncedQuery);
  }, [debouncedQuery, onDebouncedChange]);

  const showClear = value.length > 0 || showClearButtonWhenEmpty;

  return (
    <Input
      aria-label={ariaLabel ?? placeholder}
      autoFocus={autoFocus}
      className={cn("min-w-0", className)}
      data-testid={testId}
      endAddon={
        showClear ? (
          <Button
            aria-label={t("common.clear")}
            data-testid={clearTestId}
            className="size-5 rounded-full p-0 text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground sm:size-5"
            onClick={handleClear}
            size="icon-xs"
            title={t("common.clear")}
            type="button"
            variant="ghost"
          >
            <CloseIcon className="size-3" />
          </Button>
        ) : undefined
      }
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={handleKeyDown}
      placeholder={placeholder}
      ref={inputRef}
      size={size}
      startAddon={<SearchIcon className="size-3.5" />}
      value={value}
    />
  );
}
