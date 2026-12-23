"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { CheckIcon, CopyIcon } from "@inkade/ui/icons";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useCopyToClipboard, useDebounceCallback } from "usehooks-ts";
import { Button, inkadeNotifier } from "@inkade/ui";
import {
  getCachedShikiHtml,
  highlightCodeToHtml,
  type ShikiThemeKind,
} from "../../core/shiki-highlighter.ts";
import { createFrameSlicedQueue, useViewportDeferred } from "../../core/viewport-deferred.ts";

export interface ShikiCodeBlockProps {
  readonly code: string;
  readonly language: string;
  readonly theme: ShikiThemeKind;
}

/** At most two off-screen-originated highlights may tokenize concurrently after a fast scroll. */
const scheduleHighlight = createFrameSlicedQueue(2);

export const ShikiCodeBlock = React.memo(function ShikiCodeBlock({
  code,
  language,
  theme,
}: ShikiCodeBlockProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const displayLanguage = language || "text";
  const cardRef = useRef<HTMLDivElement>(null);
  const nearViewport = useViewportDeferred(cardRef, { rootMargin: "600px 0px" });
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(() =>
    getCachedShikiHtml(code, displayLanguage, theme),
  );
  const [copied, setCopied] = useState(false);
  const [, copyToClipboard] = useCopyToClipboard();
  // Stable identity so `useDebounceCallback` does not rebuild (and drop the timer) each render.
  const resetCopied = useCallback(() => setCopied(false), []);
  const scheduleResetCopied = useDebounceCallback(resetCopied, 1600);

  useEffect(() => {
    if (!nearViewport) return;
    const cached = getCachedShikiHtml(code, displayLanguage, theme);
    if (cached !== null) {
      setHighlightedHtml(cached);
      return;
    }

    let cancelled = false;
    void scheduleHighlight(async () => {
      if (cancelled) return;
      const html = await highlightCodeToHtml(code, displayLanguage, theme);
      if (!cancelled) {
        setHighlightedHtml(html);
      }
    }).catch(() => {
      // Fall back to unhighlighted <code> rendering if Shiki fails to load.
    });

    return () => {
      cancelled = true;
    };
  }, [code, displayLanguage, nearViewport, theme]);

  const handleCopy = async (): Promise<boolean> => {
    try {
      const ok = await copyToClipboard(code);
      if (ok) {
        setCopied(true);
        scheduleResetCopied();
        return true;
      }
      inkadeNotifier.error(t("controlUi.copyFailed"));
      return false;
    } catch (err) {
      inkadeNotifier.error(t("controlUi.copyFailed"), err);
      return false;
    }
  };

  const deferred = highlightedHtml === null;

  return (
    <div
      className="my-5 overflow-hidden rounded-[var(--radius-panel)] border border-border/80 bg-code text-code-foreground"
      data-code-deferred={deferred ? "true" : undefined}
      data-slot="code-block-card"
      ref={cardRef}
    >
      <div
        className="flex items-center justify-between border-b border-[var(--inkade-divider)] bg-muted/40 px-3 py-1.5 text-xs text-foreground/80"
        data-code-header="true"
      >
        <span className="font-mono font-medium text-foreground/80">{displayLanguage}</span>
        <Button onClick={() => void handleCopy()} size="xs" variant="ghost">
          {copied ? <CheckIcon className="text-success-text" /> : <CopyIcon />}
          {copied ? t("common.copied") : t("common.copy")}
        </Button>
      </div>
      {highlightedHtml ? (
        <div
          className="overflow-x-auto p-3.5 text-sm leading-relaxed [&_pre]:m-0! [&_pre]:border-0! [&_pre]:bg-transparent! [&_pre]:p-0!"
          dangerouslySetInnerHTML={{ __html: highlightedHtml }}
        />
      ) : (
        <pre className="m-0! overflow-x-auto border-0! bg-transparent! p-3.5! text-sm">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
});
