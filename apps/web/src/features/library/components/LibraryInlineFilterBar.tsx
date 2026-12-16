import { useInkadeTranslation } from "@inkade/i18n";
import { cn, PaneHeader } from "@inkade/ui";
import type React from "react";
import { useEffect } from "react";
import {
  useWorkspaceSearchBar,
  WorkspaceSearchInput,
} from "../../../features/shell/WorkspaceSearchInput.tsx";

export interface LibraryInlineFilterBarProps {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly open: boolean;
  readonly onOpenChange: (next: boolean) => void;
}

/**
 * Zero-noise in-place filter for the full-width Library list: stays at `0px` until the user presses
 * `/` (or a `q` filter is already active), then expands to a single 40px pane row. `Esc` clears + closes.
 */
export function LibraryInlineFilterBar({
  value,
  onChange,
  open,
  onOpenChange,
}: LibraryInlineFilterBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { inputRef } = useWorkspaceSearchBar({
    value,
    onChange,
    onSlashOpen: () => onOpenChange(true),
    onAfterClear: () => onOpenChange(false),
  });
  const visible = open || value.trim().length > 0;

  useEffect(() => {
    if (!visible) return;
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [inputRef, visible]);

  return (
    <div
      className={cn(
        "shrink-0 overflow-hidden transition-[height,opacity] duration-[var(--duration-quick)]",
        visible ? "h-[var(--inkade-pane-header-h)] opacity-100" : "h-0 opacity-0",
      )}
      data-slot="library-inline-filter"
      data-testid="library-inline-filter"
    >
      {visible ? (
        <PaneHeader className="gap-1.5" seamGroup="library-inline-filter">
          <WorkspaceSearchInput
            ariaLabel={t("library.inlineFilterAria")}
            className="min-w-0 flex-1"
            clearTestId="library-inline-filter-clear"
            inputRef={inputRef}
            onAfterClear={() => onOpenChange(false)}
            onChange={onChange}
            placeholder={t("library.inlineFilterPlaceholder")}
            showClearButtonWhenEmpty
            size="xs"
            slashFocus={false}
            testId="library-inline-filter-input"
            value={value}
          />
        </PaneHeader>
      ) : null}
    </div>
  );
}
