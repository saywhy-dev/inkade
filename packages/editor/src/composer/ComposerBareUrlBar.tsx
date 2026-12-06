"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { CloseIcon, FilePlusIcon, Link2Icon } from "@inkade/ui/icons";
import type React from "react";
import type { BareUrlPastePayload } from "../core/extensions/index.ts";

export interface ComposerBareUrlBarProps {
  readonly prompt: BareUrlPastePayload;
  readonly busy: boolean;
  readonly canFetchTitle: boolean;
  readonly canIngest: boolean;
  readonly onDismiss: () => void;
  readonly onFetchTitle: () => void;
  readonly onIngest: () => void;
}

export function ComposerBareUrlBar({
  prompt,
  busy,
  canFetchTitle,
  canIngest,
  onDismiss,
  onFetchTitle,
  onIngest,
}: ComposerBareUrlBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/75 bg-muted/40 px-2.5 py-1.5 text-xs"
      data-testid="composer-bare-url-bar"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <Link2Icon className="size-3.5 shrink-0 text-primary" />
        <span className="max-w-52 truncate font-mono text-[11px]">{prompt.url}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button disabled={busy} onClick={onDismiss} size="xs" type="button" variant="ghost">
          {t("editor.composerBareUrlPlain")}
        </Button>
        {canFetchTitle && (
          <Button disabled={busy} onClick={onFetchTitle} size="xs" type="button" variant="outline">
            {busy ? t("editor.composerBareUrlFetching") : t("editor.composerBareUrlBookmark")}
          </Button>
        )}
        {canIngest && (
          <Button disabled={busy} onClick={onIngest} size="xs" type="button" variant="secondary">
            <FilePlusIcon className="size-3.5" />
            {t("editor.composerBareUrlClip")}
          </Button>
        )}
        <Button
          aria-label={t("editor.composerBareUrlDismiss")}
          onClick={onDismiss}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <CloseIcon className="size-3" />
        </Button>
      </div>
    </div>
  );
}
