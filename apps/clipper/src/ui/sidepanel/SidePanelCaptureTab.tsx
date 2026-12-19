import { LazyRichMarkdownComposer } from "../shared/LazyEditor.tsx";
import type { CommentColor, DocumentId, EntityCommentId, EntityCommentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { TagChipsInput, type TagChipsInputHandle } from "@inkade/ui/composites";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Field,
  FieldLabel,
  Input,
  Separator,
} from "@inkade/ui/primitives";
import {
  BookmarkCheckIcon,
  ExternalLinkIcon,
  HighlighterIcon,
  RefreshIcon,
  SaveIcon,
  SettingsIcon,
  UndoIcon,
} from "@inkade/ui/icons";
import { useRef } from "react";
import { HIGHLIGHT_SWATCH_CSS } from "../../shared/clipper-catalog.ts";
import { HighlightColorSelector } from "../shared/HighlightColorSelector.tsx";
import { SpaceSelectField } from "../shared/SpaceSelectField.tsx";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { SidePanelHighlightsCard } from "./SidePanelHighlightsCard.tsx";

export interface SidePanelCaptureTabProps {
  readonly isConfigured: boolean;
  readonly onOpenDoc: (docId: DocumentId) => void;
  readonly onOpenOptions: (section?: string) => void;
  readonly onRetryConnect: () => void;
  readonly onQuickClip: () => void;
  readonly onSaveClipMeta: (flushedTags?: readonly string[]) => void;
  readonly onQuickCreateHighlight: () => void;
  readonly onUndoDeleteHighlight: () => void;
  readonly onUpdateHighlightColor: (highlightId: EntityCommentId, color: CommentColor) => void;
  readonly onLocateHighlight: (highlightId: EntityCommentId) => void;
  readonly onDeleteHighlight: (hl: EntityCommentRecord) => void;
  readonly onNoteChange: (highlightId: EntityCommentId, value: string) => void;
  readonly onFlushNoteNow: (highlightId: EntityCommentId) => void;
}

export function SidePanelCaptureTab({
  isConfigured,
  onOpenDoc,
  onOpenOptions,
  onRetryConnect,
  onQuickClip,
  onSaveClipMeta,
  onQuickCreateHighlight,
  onUndoDeleteHighlight,
  onUpdateHighlightColor,
  onLocateHighlight,
  onDeleteHighlight,
  onNoteChange,
  onFlushNoteNow,
}: SidePanelCaptureTabProps) {
  const { t } = useInkadeTranslation();
  const metaTagsInputRef = useRef<TagChipsInputHandle | null>(null);
  const {
    connectionStatus,
    connectionError,
    lookup,
    extracted,
    activeTab,
    matchedTemplateName,
    spaces,
    spaceId,
    tagSuggestions,
    clipTitleDraft,
    clipTagsDraft,
    savingMeta,
    appendToDaily,
    clipping,
    selection,
    selectionHighlightColor,
    selectionHighlightNote,
    creatingHighlight,
    pendingDeleteHl,
    noteDrafts,
    noteSaveStates,
    driftedHighlightIds,
    busyHlId,
    setField,
  } = useSidePanelStore();

  const clipBtnLabel = clipping
    ? t("clipper.clippingPage")
    : lookup?.found
      ? t("clipper.updateExistingClipBtn")
      : t("clipper.clipPageBtn");

  return (
    <>
      {isConfigured && connectionStatus === "error" ? (
        <Card className="gap-2 rounded-lg px-3 py-3">
          <strong className="text-[12.5px] font-semibold text-destructive-text">
            {t("clipper.sidePanelDisconnectedTitle")}
          </strong>
          <span className="break-words text-xs leading-relaxed text-muted-foreground">
            {connectionError || t("clipper.sidePanelDisconnectedDesc")}
          </span>
          <div className="flex items-center gap-2 pt-0.5">
            <Button className="flex-1" onClick={onRetryConnect} size="xs" variant="outline">
              <RefreshIcon className="size-3" />
              <span>{t("clipper.sidePanelRetryConnectBtn")}</span>
            </Button>
            <Button onClick={() => onOpenOptions("connection")} size="xs" variant="outline">
              <SettingsIcon className="size-3" />
              <span>{t("clipper.openSettingsBtn")}</span>
            </Button>
          </div>
        </Card>
      ) : null}

      <Card className="gap-2.5 rounded-lg px-3 py-3">
        <div className="flex items-center justify-between gap-2">
          <Badge
            className={lookup?.found ? "tabular-nums" : undefined}
            size="sm"
            variant={lookup?.found ? "success" : "outline"}
          >
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 rounded-full ${
                lookup?.found ? "bg-success" : "bg-muted-foreground/50"
              }`}
            />
            <span>
              {lookup?.found
                ? t("clipper.sidePanelStatusClipped", { count: lookup.comments.length })
                : t("clipper.sidePanelStatusUnclipped")}
            </span>
          </Badge>
          {lookup?.document ? (
            <Button
              className="h-auto px-1 py-0 text-xs"
              onClick={() => onOpenDoc(lookup.document!.id)}
              size="xs"
              variant="link"
            >
              <span>{t("clipper.openInInkade")}</span>
              <ExternalLinkIcon className="size-3" />
            </Button>
          ) : null}
        </div>

        {extracted || activeTab?.url ? (
          <>
            <strong className="text-[13px] font-semibold text-foreground">
              {extracted?.title || activeTab?.title || activeTab?.url}
            </strong>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <span
                className="min-w-0 max-w-full truncate"
                title={extracted?.meta.domain ?? activeTab?.url ?? ""}
              >
                {extracted?.meta.domain ?? activeTab?.url ?? ""}
              </span>
              {matchedTemplateName ? (
                <Badge size="sm" variant="secondary">
                  {matchedTemplateName}
                </Badge>
              ) : null}
            </div>

            {spaces.length > 0 ? (
              <SpaceSelectField
                id="sp-space"
                label={t("clipper.spaceLabel")}
                onChange={(val) => setField("spaceId", val)}
                showUnspecifiedLabelWhenEmpty
                spaces={spaces}
                value={spaceId}
              />
            ) : null}

            <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
              <Checkbox
                checked={appendToDaily}
                onCheckedChange={(checked) => setField("appendToDaily", Boolean(checked))}
              />
              <span>{t("clipper.appendDailyToggle")}</span>
            </label>

            <Button
              disabled={!isConfigured || !extracted || clipping}
              onClick={onQuickClip}
              size="sm"
            >
              <BookmarkCheckIcon className="size-3.5" />
              <span>{clipBtnLabel}</span>
            </Button>

            {lookup?.found && lookup.document ? (
              <>
                <Separator />
                <div className="flex flex-col gap-2">
                  <span className="text-[11.5px] font-medium text-muted-foreground">
                    {t("clipper.sidePanelEditClipTitle")}
                  </span>
                  <Field className="w-full min-w-0">
                    <FieldLabel className="text-[11px] text-muted-foreground" htmlFor="sp-meta-title">
                      {t("clipper.titleLabel")}
                    </FieldLabel>
                    <Input
                      className="w-full"
                      id="sp-meta-title"
                      onChange={(e) => setField("clipTitleDraft", e.target.value)}
                      placeholder={t("clipper.titlePlaceholder")}
                      size="sm"
                      type="text"
                      value={clipTitleDraft}
                    />
                  </Field>
                  <Field className="w-full min-w-0">
                    <FieldLabel className="text-[11px] text-muted-foreground" htmlFor="sp-meta-tags">
                      {t("clipper.tagsLabel")}
                    </FieldLabel>
                    <TagChipsInput
                      id="sp-meta-tags"
                      onChange={(next) => setField("clipTagsDraft", next)}
                      placeholder={t("clipper.tagsPlaceholder")}
                      ref={metaTagsInputRef}
                      suggestions={tagSuggestions}
                      tags={clipTagsDraft}
                    />
                  </Field>
                  <Button
                    disabled={!isConfigured || savingMeta}
                    onClick={() => onSaveClipMeta(metaTagsInputRef.current?.flushPending())}
                    size="xs"
                    variant="outline"
                  >
                    <SaveIcon className="size-3" />
                    <span>{t("clipper.sidePanelSaveMetaBtn")}</span>
                  </Button>
                </div>
              </>
            ) : null}
          </>
        ) : (
          <span className="text-xs text-muted-foreground">{t("clipper.noActiveTab")}</span>
        )}
      </Card>

      {selection && selection.quote.trim().length >= 2 ? (
        <Card className="gap-2 rounded-lg px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-foreground">
              <HighlighterIcon className="size-3" />
              <span>{t("clipper.sidePanelQuickHighlightTitle")}</span>
            </span>
            <Button
              disabled={!isConfigured || creatingHighlight}
              onClick={onQuickCreateHighlight}
              size="xs"
            >
              <span>
                {creatingHighlight
                  ? t("clipper.syncingHighlight")
                  : t("clipper.syncHighlightBtn")}
              </span>
            </Button>
          </div>
          <div className="ink-quote-preview">
            <span
              aria-hidden="true"
              className="mt-1.5 size-1.5 shrink-0 rounded-full"
              style={{ background: HIGHLIGHT_SWATCH_CSS[selectionHighlightColor] }}
            />
            <span className="min-w-0 flex-1">{selection.quote}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">
              {t("clipper.sidePanelHighlightColorLabel")}
            </span>
            <HighlightColorSelector
              onChange={(color) => setField("selectionHighlightColor", color)}
              value={selectionHighlightColor}
              variant="compact"
            />
          </div>
          <LazyRichMarkdownComposer
            ariaLabel={t("clipper.highlightNoteLabel")}
            maxHeightClassName="max-h-28"
            minRows={2}
            onChange={(md) => setField("selectionHighlightNote", md)}
            onSubmit={onQuickCreateHighlight}
            placeholder={t("clipper.sidePanelHighlightNotePlaceholder")}
            preset="compact"
            value={selectionHighlightNote}
          />
        </Card>
      ) : null}

      {pendingDeleteHl ? (
        <div className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--border-overlay)] bg-card px-2.5 py-2 text-xs leading-snug shadow-[var(--shadow-control)]">
          <span className="truncate text-xs">{t("clipper.sidePanelDeleteUndoPrompt")}</span>
          <Button onClick={onUndoDeleteHighlight} size="xs" variant="outline">
            <UndoIcon className="size-3" />
            <span>{t("common.undo")}</span>
          </Button>
        </div>
      ) : null}

      <SidePanelHighlightsCard
        busyHlId={busyHlId}
        driftedHighlightIds={driftedHighlightIds}
        highlights={lookup?.comments ?? []}
        noteDrafts={noteDrafts}
        noteSaveStates={noteSaveStates}
        onDelete={onDeleteHighlight}
        onFlushNoteNow={onFlushNoteNow}
        onLocate={onLocateHighlight}
        onNoteChange={onNoteChange}
        onUpdateColor={onUpdateHighlightColor}
      />
    </>
  );
}
