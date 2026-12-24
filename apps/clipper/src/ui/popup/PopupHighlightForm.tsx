import { getCommentColorSpec } from "@inkade/core";
import { LazyRichMarkdownComposer } from "../shared/LazyEditor.tsx";
import { useInkadeTranslation } from "@inkade/i18n";
import { KbdChordGroup } from "@inkade/ui/composites";
import { Button, Card, Field, FieldLabel, Separator } from "@inkade/ui/primitives";
import { HighlighterIcon } from "@inkade/ui/icons";
import { HighlightColorSelector } from "../shared/HighlightColorSelector.tsx";
import { usePopupStore } from "../stores/popup-store.ts";

export interface PopupHighlightFormProps {
  readonly isConfigured: boolean;
  readonly onSyncHighlight: () => void;
  readonly onClipSelectionOnly: () => void;
}

export function PopupHighlightForm({
  isConfigured,
  onSyncHighlight,
  onClipSelectionOnly,
}: PopupHighlightFormProps) {
  const { t } = useInkadeTranslation();
  const { selection, highlightColor, highlightNote, submittingHighlight, setField } = usePopupStore();

  if (!selection || selection.quote.trim().length < 2) {
    return (
      <Card className="gap-2 rounded-lg px-3 py-3">
        <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground">
          <HighlighterIcon className="size-3" />
          <span>{t("clipper.selectionHeading")}</span>
        </span>
        <p className="m-0 text-xs text-muted-foreground">{t("clipper.selectionEmptyHint")}</p>
      </Card>
    );
  }

  return (
    <Card className="gap-2.5 rounded-lg px-3 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground">
          <HighlighterIcon className="size-3" />
          <span>{t("clipper.selectionHeading")}</span>
        </span>
        <span className="text-[11px] text-muted-foreground tabular-nums">
          {t("clipper.regionPickerWords", { count: selection.quote.length })}
        </span>
      </div>

      <div className="ink-quote-preview" title={t("clipper.selectionQuoteLabel")}>
        <span
          aria-hidden="true"
          className="mt-1.5 size-1.5 shrink-0 rounded-full"
          style={{ background: getCommentColorSpec(highlightColor).swatchHex }}
        />
        <span className="min-w-0 flex-1">{selection.quote}</span>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[11.5px] font-medium text-muted-foreground">
          {t("clipper.highlightColorLabel")}
        </span>
        <HighlightColorSelector
          onChange={(color) => setField("highlightColor", color)}
          value={highlightColor}
        />
      </div>

      <Separator />

      <Field className="w-full min-w-0">
        <FieldLabel className="text-[11.5px] text-muted-foreground" htmlFor="highlight-note">
          {t("clipper.highlightNoteLabel")}
        </FieldLabel>
        <LazyRichMarkdownComposer
          ariaLabel={t("clipper.highlightNoteLabel")}
          autoFocus
          id="highlight-note"
          maxHeightClassName="max-h-36"
          minRows={2}
          onChange={(md) => setField("highlightNote", md)}
          onSubmit={onSyncHighlight}
          placeholder={t("clipper.highlightNotePlaceholder")}
          preset="compact"
          value={highlightNote}
        />
      </Field>

      <p className="m-0 text-[10.5px] leading-snug text-muted-foreground">
        {t("clipper.highlightModeHint")}
      </p>

      <div className="flex items-center gap-2">
        <Button
          className="flex-1"
          disabled={!isConfigured}
          loading={submittingHighlight}
          onClick={onSyncHighlight}
          size="sm"
        >
          <HighlighterIcon className="size-3.5" />
          <span>
            {submittingHighlight ? t("clipper.syncingHighlight") : t("clipper.syncHighlightBtn")}
          </span>
          {!submittingHighlight ? <KbdChordGroup chord="⌘+⏎" size="sm" /> : null}
        </Button>
        <Button
          disabled={!isConfigured || submittingHighlight}
          onClick={onClipSelectionOnly}
          size="sm"
          variant="outline"
        >
          <span>{t("clipper.clipSelectionOnlyBtn")}</span>
        </Button>
      </div>
    </Card>
  );
}
