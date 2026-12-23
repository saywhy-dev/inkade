"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { Button, EditorPopoverSurface, Input } from "@inkade/ui";
import { CheckIcon } from "@inkade/ui/icons";
import type React from "react";

export interface ComposerLinkEditorFormProps {
  readonly value: string;
  readonly error: string | null;
  readonly onValueChange: (next: string) => void;
  readonly onClearError: () => void;
  readonly onCancel?: (() => void) | undefined;
  readonly onSubmit: (event: React.FormEvent) => void;
}

/** Inline link editor drawer body shared by the composer's selection toolbar. */
export function ComposerLinkEditorForm({
  value,
  error,
  onValueChange,
  onClearError,
  onCancel,
  onSubmit,
}: ComposerLinkEditorFormProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <EditorPopoverSurface className="w-72" density="panel">
      <form className="flex flex-col gap-1" onSubmit={onSubmit}>
        <div className="flex items-center gap-1.5">
          <Input
            autoFocus
            className="h-7 flex-1 text-xs"
            onChange={(event) => {
              onClearError();
              onValueChange(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape" && onCancel) {
                event.preventDefault();
                event.stopPropagation();
                onCancel();
              }
            }}
            placeholder={t("editor.bubbleLinkPlaceholder")}
            value={value}
          />
          <Button size="icon-xs" type="submit" variant="default">
            <CheckIcon className="size-3.5" />
          </Button>
        </div>
        {error && <p className="text-[11px] text-destructive-text">{error}</p>}
      </form>
    </EditorPopoverSurface>
  );
}
