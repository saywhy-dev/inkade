import { LazyRichMarkdownComposer } from "../shared/LazyEditor.tsx";
import type { CommentColor, DocumentId, EntityCommentId, EntityCommentRecord, SpaceId } from "@inkade/core";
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
  SparklesIcon,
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
  readonly switching?: boolean | undefined;
  readonly noteSaveErrors?: Readonly<Record<string, string>> | undefined;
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
  readonly onOpenHandoff?: ((options?: { readonly includeSelection?: boolean }) => void) | undefined;
  readonly onTitleDraftChange?: ((value: string) => void) | undefined;
  readonly onTagsDraftChange?: ((tags: string[]) => void) | undefined;
  readonly onSpaceChange?: ((spaceId: SpaceId | "") => void) | undefined;
  readonly onAppendDailyChange?: ((checked: boolean) => void) | undefined;
  readonly onSelectionNoteChange?: ((note: string) => void) | undefined;
  readonly onSelectionColorChange?: ((color: CommentColor) => void) | undefined;
}

function SidePanelMetaEditor({
  isConfigured,
  savingMeta,
  switching,
  clipTitleDraft,
  clipTagsDraft,
  tagSuggestions,
  onSaveClipMeta,
  onTitleDraftChange,
  onTagsDraftChange,
}: {
  readonly isConfigured: boolean;
  readonly savingMeta: boolean;
  readonly switching: boolean;
  readonly clipTitleDraft: string;
  readonly clipTagsDraft: string[];
  readonly tagSuggestions: ReturnType<typeof useSidePanelStore.getState>["tagSuggestions"];
  readonly onSaveClipMeta: (flushedTags?: readonly string[]) => void;
  readonly onTitleDraftChange: (value: string) => void;
  readonly onTagsDraftChange: (tags: string[]) => void;
}) {
  const { t } = useInkadeTranslation();
  const metaTagsInputRef = useRef<TagChipsInputHandle | null>(null);
  return (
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
            onChange={(e) => onTitleDraftChange(e.target.value)}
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
            onChange={onTagsDraftChange}
            placeholder={t("clipper.tagsPlaceholder")}
            ref={metaTagsInputRef}
            suggestions={tagSuggestions}
            tags={clipTagsDraft}
          />
        </Field>
        <Button
          disabled={!isConfigured || savingMeta || switching}
          onClick={() => onSaveClipMeta(metaTagsInputRef.current?.flushPending())}
          size="xs"
          variant="outline"
        >
          <SaveIcon className="size-3" />
          <span>{t("clipper.sidePanelSaveMetaBtn")}</span>
        </Button>
      </div>
    </>
  );
}

function resolveSourceInfo(
  extracted: ReturnType<typeof useSidePanelStore.getState>["extracted"],
  activeTab: ReturnType<typeof useSidePanelStore.getState>["activeTab"],
): { readonly fullSourceUrl: string; readonly sourceDisplay: string } {
  let fullSourceUrl = "";
  if (extracted?.url) fullSourceUrl = extracted.url;
  else if (activeTab?.url) fullSourceUrl = activeTab.url;

  let sourceDisplay = "";
  if (extracted?.meta.domain) sourceDisplay = extracted.meta.domain;
  else if (activeTab?.url) sourceDisplay = activeTab.url;

  return { fullSourceUrl, sourceDisplay };
}

function SidePanelActiveSourceCard({
  isConfigured,
  switching,
  onOpenDoc,
  onOpenHandoff,
  onQuickClip,
  onSaveClipMeta,
  onSpaceChange,
  onAppendDailyChange,
  onTitleDraftChange,
  onTagsDraftChange,
}: {
  readonly isConfigured: boolean;
  readonly switching: boolean;
  readonly onOpenDoc: (docId: DocumentId) => void;
  readonly onOpenHandoff?: ((options?: { readonly includeSelection?: boolean }) => void) | undefined;
  readonly onQuickClip: () => void;
  readonly onSaveClipMeta: (flushedTags?: readonly string[]) => void;
  readonly onSpaceChange: (spaceId: SpaceId | "") => void;
  readonly onAppendDailyChange: (checked: boolean) => void;
  readonly onTitleDraftChange: (value: string) => void;
  readonly onTagsDraftChange: (tags: string[]) => void;
}) {
  const { t } = useInkadeTranslation();
  const {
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
  } = useSidePanelStore();

  const { fullSourceUrl, sourceDisplay } = resolveSourceInfo(extracted, activeTab);
  let clipBtnLabel = t("clipper.clipPageBtn");
  if (clipping) {
    clipBtnLabel = t("clipper.clippingPage");
  } else if (lookup?.found) {
    clipBtnLabel = t("clipper.updateExistingClipBtn");
  }

  return (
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
          <div className="flex min-w-0 flex-nowrap items-center justify-between gap-1.5 text-[11px] text-muted-foreground">
            <span className="min-w-0 flex-1 truncate" title={fullSourceUrl}>
              {sourceDisplay}
            </span>
            {matchedTemplateName ? (
              <Badge className="shrink-0" size="sm" variant="secondary">
                {matchedTemplateName}
              </Badge>
            ) : null}
          </div>

          {spaces.length > 0 ? (
            <SpaceSelectField
              id="sp-space"
              label={t("clipper.spaceLabel")}
              onChange={onSpaceChange}
              showUnspecifiedLabelWhenEmpty
              spaces={spaces}
              value={spaceId}
            />
          ) : null}

          <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
            <Checkbox
              checked={appendToDaily}
              onCheckedChange={(checked) => onAppendDailyChange(Boolean(checked))}
            />
            <span>{t("clipper.appendDailyToggle")}</span>
          </label>

          <div className="flex items-center gap-1.5">
            <Button
              className="flex-1"
              disabled={!isConfigured || !extracted || clipping || switching}
              onClick={onQuickClip}
              size="sm"
            >
              <BookmarkCheckIcon className="size-3.5" />
              <span>{clipBtnLabel}</span>
            </Button>
            {onOpenHandoff ? (
              <Button
                data-testid="sidepanel-handoff-trigger"
                onClick={() => onOpenHandoff()}
                size="sm"
                type="button"
                variant="outline"
              >
                <SparklesIcon className="size-3.5" />
                <span>{t("clipper.sidePanelHandoffBtn")}</span>
                {(lookup?.threadBindings.length ?? 0) > 0 ? (
                  <Badge className="ml-0.5 tabular-nums" size="sm" variant="secondary">
                    {lookup?.threadBindings.length}
                  </Badge>
                ) : null}
              </Button>
            ) : null}
          </div>

          {lookup?.found && lookup.document ? (
            <SidePanelMetaEditor
              clipTagsDraft={clipTagsDraft}
              clipTitleDraft={clipTitleDraft}
              isConfigured={isConfigured}
              onSaveClipMeta={onSaveClipMeta}
              onTagsDraftChange={onTagsDraftChange}
              onTitleDraftChange={onTitleDraftChange}
              savingMeta={savingMeta}
              switching={switching}
              tagSuggestions={tagSuggestions}
            />
          ) : null}
        </>
      ) : (
        <span className="text-xs text-muted-foreground">{t("clipper.noActiveTab")}</span>
      )}
    </Card>
  );
}

function SidePanelQuickHighlightCard({
  isConfigured,
  switching,
  onOpenHandoff,
  onQuickCreateHighlight,
  onSelectionColorChange,
  onSelectionNoteChange,
}: {
  readonly isConfigured: boolean;
  readonly switching: boolean;
  readonly onOpenHandoff?: ((options?: { readonly includeSelection?: boolean }) => void) | undefined;
  readonly onQuickCreateHighlight: () => void;
  readonly onSelectionColorChange: (color: CommentColor) => void;
  readonly onSelectionNoteChange: (note: string) => void;
}) {
  const { t } = useInkadeTranslation();
  const { selection, selectionHighlightColor, selectionHighlightNote, creatingHighlight } =
    useSidePanelStore();

  if (!selection || selection.quote.trim().length < 2) return null;

  return (
    <Card className="gap-2 rounded-lg px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-foreground">
          <HighlighterIcon className="size-3" />
          <span>{t("clipper.sidePanelQuickHighlightTitle")}</span>
        </span>
        <div className="flex items-center gap-1">
          {onOpenHandoff ? (
            <Button
              data-testid="sidepanel-send-quote-trigger"
              onClick={() => onOpenHandoff({ includeSelection: true })}
              size="xs"
              type="button"
              variant="outline"
            >
              <SparklesIcon className="size-3" />
              <span>{t("clipper.sidePanelSendQuoteBtn")}</span>
            </Button>
          ) : null}
          <Button
            disabled={!isConfigured || creatingHighlight || switching}
            onClick={onQuickCreateHighlight}
            size="xs"
          >
            <span>
              {creatingHighlight ? t("clipper.syncingHighlight") : t("clipper.syncHighlightBtn")}
            </span>
          </Button>
        </div>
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
          onChange={onSelectionColorChange}
          value={selectionHighlightColor}
          variant="compact"
        />
      </div>
      <LazyRichMarkdownComposer
        ariaLabel={t("clipper.highlightNoteLabel")}
        maxHeightClassName="max-h-28"
        minRows={2}
        onChange={onSelectionNoteChange}
        onSubmit={onQuickCreateHighlight}
        placeholder={t("clipper.sidePanelHighlightNotePlaceholder")}
        preset="compact"
        value={selectionHighlightNote}
      />
    </Card>
  );
}

export function SidePanelCaptureTab({
  isConfigured,
  switching = false,
  noteSaveErrors,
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
  onOpenHandoff,
  onTitleDraftChange,
  onTagsDraftChange,
  onSpaceChange,
  onAppendDailyChange,
  onSelectionNoteChange,
  onSelectionColorChange,
}: SidePanelCaptureTabProps) {
  const { t } = useInkadeTranslation();
  const {
    connectionStatus,
    connectionError,
    lookup,
    pendingDeleteHl,
    noteDrafts,
    noteSaveStates,
    driftedHighlightIds,
    busyHlId,
    setField,
  } = useSidePanelStore();

  const handleSpaceChange = onSpaceChange ?? ((val: SpaceId | "") => setField("spaceId", val));
  const handleAppendDailyChange =
    onAppendDailyChange ?? ((checked: boolean) => setField("appendToDaily", checked));
  const handleTitleDraftChange =
    onTitleDraftChange ?? ((value: string) => setField("clipTitleDraft", value));
  const handleTagsDraftChange =
    onTagsDraftChange ?? ((next: string[]) => setField("clipTagsDraft", next));
  const handleSelectionColorChange =
    onSelectionColorChange ?? ((color: CommentColor) => setField("selectionHighlightColor", color));
  const handleSelectionNoteChange =
    onSelectionNoteChange ?? ((md: string) => setField("selectionHighlightNote", md));

  return (
    <>
      {switching ? (
        <div
          aria-live="polite"
          className="flex items-center gap-2 rounded-md border border-border/80 bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground"
          role="status"
        >
          <span aria-hidden="true" className="size-1.5 shrink-0 animate-pulse rounded-full bg-foreground/60" />
          <span>{t("clipper.sidePanelSwitchingTab")}</span>
        </div>
      ) : null}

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

      <SidePanelActiveSourceCard
        isConfigured={isConfigured}
        onAppendDailyChange={handleAppendDailyChange}
        onOpenDoc={onOpenDoc}
        onOpenHandoff={onOpenHandoff}
        onQuickClip={onQuickClip}
        onSaveClipMeta={onSaveClipMeta}
        onSpaceChange={handleSpaceChange}
        onTagsDraftChange={handleTagsDraftChange}
        onTitleDraftChange={handleTitleDraftChange}
        switching={switching}
      />

      <SidePanelQuickHighlightCard
        isConfigured={isConfigured}
        onOpenHandoff={onOpenHandoff}
        onQuickCreateHighlight={onQuickCreateHighlight}
        onSelectionColorChange={handleSelectionColorChange}
        onSelectionNoteChange={handleSelectionNoteChange}
        switching={switching}
      />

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
        noteSaveErrors={noteSaveErrors}
        noteSaveStates={noteSaveStates}
        onDelete={onDeleteHighlight}
        onFlushNoteNow={onFlushNoteNow}
        onLocate={onLocateHighlight}
        onNoteChange={onNoteChange}
        onRetryNoteSave={onFlushNoteNow}
        onUpdateColor={onUpdateHighlightColor}
      />
    </>
  );
}
