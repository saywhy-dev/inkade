import { LazyInkadeRichText, LazyRichMarkdownComposer } from "../shared/LazyEditor.tsx";
import type { CommentColor, EntityCommentId, EntityCommentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Card, CopyButton, Separator } from "@inkade/ui/primitives";
import { MapPinIcon, RefreshIcon, TrashIcon } from "@inkade/ui/icons";
import { useState } from "react";
import { getCommentQuote, isTextQuoteComment } from "../../shared/comment-helpers.ts";
import { HighlightColorSelector } from "../shared/HighlightColorSelector.tsx";
import { HIGHLIGHT_SWATCH_CSS } from "../../shared/clipper-catalog.ts";
import type { NoteSaveState } from "../stores/sidepanel-store.ts";

function resolveModKeyLabel(): string {
  if (typeof navigator === "undefined") return "Ctrl";
  const hint = navigator.platform ? navigator.platform : navigator.userAgent;
  return /mac|iphone|ipad/i.test(hint) ? "⌘" : "Ctrl";
}

export interface SidePanelHighlightsCardProps {
  readonly highlights: readonly EntityCommentRecord[];
  readonly noteDrafts: Readonly<Record<string, string>>;
  readonly noteSaveStates: Readonly<Record<string, NoteSaveState>>;
  readonly noteSaveErrors?: Readonly<Record<string, string>> | undefined;
  readonly driftedHighlightIds: readonly string[];
  readonly busyHlId: EntityCommentId | null;
  readonly onUpdateColor: (highlightId: EntityCommentId, color: CommentColor) => void;
  readonly onLocate: (highlightId: EntityCommentId) => void;
  readonly onDelete: (hl: EntityCommentRecord) => void;
  readonly onNoteChange: (highlightId: EntityCommentId, value: string) => void;
  readonly onFlushNoteNow: (highlightId: EntityCommentId) => void;
  readonly onRetryNoteSave?: ((highlightId: EntityCommentId) => void) | undefined;
}

export function SidePanelHighlightsCard({
  highlights,
  noteDrafts,
  noteSaveStates,
  noteSaveErrors,
  driftedHighlightIds,
  busyHlId,
  onUpdateColor,
  onLocate,
  onDelete,
  onNoteChange,
  onFlushNoteNow,
  onRetryNoteSave,
}: SidePanelHighlightsCardProps) {
  const { t } = useInkadeTranslation();
  const [editingHighlightId, setEditingHighlightId] = useState<EntityCommentId | null>(null);

  const modKey = resolveModKeyLabel();
  return (
    <Card className="gap-2.5 rounded-lg px-3 py-3">
      <h2 className="m-0 text-xs font-semibold text-foreground tabular-nums">
        {t("clipper.sidePanelHighlightsTitle", { count: highlights.length })}
      </h2>
      {highlights.length > 0 ? (
        highlights.map((hl, index) => {
          const saveState = noteSaveStates[hl.id];
          const saveError = noteSaveErrors && hl.id in noteSaveErrors ? noteSaveErrors[hl.id] : undefined;
          const quote = getCommentQuote(hl);
          const isDiscussion = !isTextQuoteComment(hl);
          const isDrifted = !isDiscussion && driftedHighlightIds.includes(hl.id);
          const noteDraftValue = hl.id in noteDrafts ? noteDrafts[hl.id] : undefined;
          let saveStateLabel = "";
          if (saveState === "saving") saveStateLabel = t("clipper.noteSaving");
          else if (saveError) saveStateLabel = t("clipper.noteSaveFailed");
          else if (saveState === "saved") saveStateLabel = t("clipper.noteSaved");
          else if (saveState === "dirty") saveStateLabel = t("clipper.noteDirty");

          return (
            <div className="flex flex-col gap-2" key={hl.id}>
              {index > 0 ? <Separator /> : null}
              <div className="ink-quote-preview">
                <span
                  aria-hidden="true"
                  className="mt-1.5 size-1.5 shrink-0 rounded-full"
                  style={{ background: HIGHLIGHT_SWATCH_CSS[hl.color] }}
                />
                <span className={isDiscussion ? "min-w-0 flex-1 font-medium" : "min-w-0 flex-1"}>
                  {isDiscussion ? t("clipper.discussionsTitle") : quote}
                </span>
              </div>
              {isDrifted ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-muted/40 px-2 py-1">
                  <Badge size="sm" variant="warning">
                    {t("clipper.sidePanelHighlightDriftedBadge")}
                  </Badge>
                  <div className="flex items-center gap-1">
                    <Button
                      onClick={() => onLocate(hl.id)}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      <MapPinIcon className="size-3" />
                      <span>{t("clipper.overlayRelocateBtn")}</span>
                    </Button>
                    <CopyButton
                      copiedLabel={t("clipper.sidePanelCopied")}
                      label={t("clipper.sidePanelHighlightCopyQuoteBtn")}
                      showLabel
                      size="xs"
                      value={quote}
                      variant="outline"
                    />
                  </div>
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-2">
                <HighlightColorSelector
                  disabled={busyHlId === hl.id}
                  onChange={(color) => onUpdateColor(hl.id, color)}
                  value={hl.color}
                  variant="compact"
                />
                <div className="flex items-center gap-1">
                  {saveStateLabel ? (
                    <span
                      className={
                        saveError && saveState !== "saving"
                          ? "text-[10.5px] font-medium text-destructive-text"
                          : "text-[10.5px] text-muted-foreground"
                      }
                      role={saveError && saveState !== "saving" ? "alert" : "status"}
                    >
                      {saveStateLabel}
                    </span>
                  ) : null}
                  {!isDiscussion ? (
                    <CopyButton
                      copiedLabel={t("clipper.sidePanelCopied")}
                      label={t("clipper.sidePanelHighlightCopyQuoteBtn")}
                      size="xs"
                      value={quote}
                      variant="ghost"
                    />
                  ) : null}
                  {!isDiscussion ? (
                    <Button
                      aria-label={t("clipper.sidePanelLocateHighlight")}
                      onClick={() => onLocate(hl.id)}
                      size="icon-xs"
                      title={t("clipper.sidePanelLocateHighlight")}
                      variant="outline"
                    >
                      <MapPinIcon className="size-3" />
                    </Button>
                  ) : null}
                  <Button
                    aria-label={t("clipper.sidePanelDeleteHighlight")}
                    disabled={busyHlId === hl.id}
                    onClick={() => onDelete(hl)}
                    size="icon-xs"
                    title={t("clipper.sidePanelDeleteHighlight")}
                    variant="destructive-outline"
                  >
                    <TrashIcon className="size-3" />
                  </Button>
                </div>
              </div>
              {saveError && saveState !== "saving" ? (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive-border bg-destructive-subtle px-2 py-1 text-[11px] text-destructive-text"
                  role="alert"
                >
                  <span className="min-w-0 flex-1 break-words">{saveError}</span>
                  <div className="flex items-center gap-1">
                    {noteDraftValue ? (
                      <CopyButton
                        copiedLabel={t("clipper.sidePanelCopied")}
                        label={t("clipper.sidePanelCopyNoteDraft")}
                        showLabel
                        size="xs"
                        value={noteDraftValue}
                        variant="outline"
                      />
                    ) : null}
                    <Button
                      onClick={() => (onRetryNoteSave ?? onFlushNoteNow)(hl.id)}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      <RefreshIcon className="size-3" />
                      <span>{t("common.retry")}</span>
                    </Button>
                  </div>
                </div>
              ) : null}
              {editingHighlightId === hl.id ? (
                <LazyRichMarkdownComposer
                  ariaLabel={t("clipper.highlightNoteLabel")}
                  autoFocus
                  maxHeightClassName="max-h-32"
                  minRows={2}
                  onBlur={() => {
                    onFlushNoteNow(hl.id);
                    setEditingHighlightId((prev) => (prev === hl.id ? null : prev));
                  }}
                  onChange={(md) => onNoteChange(hl.id, md)}
                  onSubmit={() => {
                    onFlushNoteNow(hl.id);
                    setEditingHighlightId(null);
                  }}
                  placeholder={t("clipper.sidePanelHighlightNotePlaceholder", { modKey })}
                  preset="compact"
                  value={noteDrafts[hl.id] ?? ""}
                />
              ) : (
                <Button
                  className="h-auto w-full cursor-text items-start justify-start border-input/75 bg-card/70 px-2.5 py-1.5 text-left text-[12px] font-normal leading-relaxed whitespace-normal hover:border-[color-mix(in_oklab,var(--input)_72%,var(--foreground)_28%)] hover:bg-card/70"
                  onClick={() => setEditingHighlightId(hl.id)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {(noteDrafts[hl.id] ?? "").trim() ? (
                    <LazyInkadeRichText compact markdown={noteDrafts[hl.id] ?? ""} />
                  ) : (
                    <span className="text-muted-foreground">
                      {t("clipper.sidePanelHighlightNotePlaceholder", { modKey })}
                    </span>
                  )}
                </Button>
              )}
            </div>
          );
        })
      ) : (
        <span className="text-xs text-muted-foreground">{t("clipper.sidePanelNoHighlights")}</span>
      )}
    </Card>
  );
}
