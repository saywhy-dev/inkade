import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Input } from "@inkade/ui";
import { CloseIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useRef } from "react";
import { useEventListener } from "usehooks-ts";
import { hasActiveOverlayInDom, isEditableEventTarget } from "../../../lib/shortcuts.ts";

export interface LibraryInlineFilterBarProps {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly open: boolean;
  readonly onOpenChange: (next: boolean) => void;
}

/**
 * Zero-noise in-place filter for the full-width Library list: stays at `0px` until the user presses
 * `/` (or a `q` filter is already active), then expands to a single 32px row. `Esc` clears + closes.
 */
export function LibraryInlineFilterBar({
  value,
  onChange,
  open,
  onOpenChange,
}: LibraryInlineFilterBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const visible = open || value.trim().length > 0;

  useEffect(() => {
    if (!visible) return;
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [visible]);

  useEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    if (hasActiveOverlayInDom() || isEditableEventTarget(event.target)) return;
    event.preventDefault();
    onOpenChange(true);
  });

  return (
    <div
      className={cn(
        "shrink-0 overflow-hidden transition-[height,opacity] duration-[var(--duration-quick)]",
        visible ? "h-9 opacity-100" : "h-0 opacity-0",
      )}
      data-slot="library-inline-filter"
      data-testid="library-inline-filter"
    >
      {visible ? (
        <div className="flex h-9 items-center gap-1.5 border-b border-[var(--inkade-divider)] px-[var(--inkade-pad-pane)]">
          <Input
            aria-label={t("library.inlineFilterAria")}
            className="min-w-0 flex-1"
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              onChange("");
              onOpenChange(false);
            }}
            placeholder={t("library.inlineFilterPlaceholder")}
            ref={inputRef}
            size="xs"
            startAddon={<SearchIcon />}
            value={value}
          />
          <Button
            aria-label={t("common.clear")}
            onClick={() => {
              onChange("");
              onOpenChange(false);
            }}
            size="icon-xs"
            title={t("common.clear")}
            variant="ghost"
          >
            <CloseIcon className="size-3.5" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
