import {
  resolveDocumentDisplayTitle,
  type DocumentSummary,
  type ParsedQuickTaskSyntax,
} from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { detectEditorTrigger } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  DocumentKindIcon,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
  INKADE_MEDIA_QUERIES,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { DocumentTextIcon, FilePlusIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import { useMediaQuery } from "usehooks-ts";
import { QuickAddSyntaxPreview } from "./components/QuickAddSyntaxPreview.tsx";
import type { QuickAddPreset } from "./types.ts";

export interface TasksQuickAddBarProps {
  readonly form: UseFormReturn<{ text: string }>;
  readonly hasQuickTokens: boolean;
  readonly inputRef: React.MutableRefObject<HTMLInputElement | null>;
  readonly isPending: boolean;
  readonly onPresetChange: (preset: QuickAddPreset) => void;
  readonly onSubmit: React.FormEventHandler<HTMLFormElement>;
  readonly parsedQuickSyntax: ParsedQuickTaskSyntax;
  readonly quickAddPreset: QuickAddPreset;
  readonly watchedText: string;
  readonly workspaceDocs?: readonly DocumentSummary[] | undefined;
  readonly noteDraft?: string | undefined;
  readonly onNoteDraftChange?: ((md: string) => void) | undefined;
  readonly noteExpanded?: boolean | undefined;
  readonly onToggleNoteExpanded?: (() => void) | undefined;
  readonly selectedLinkDoc?: DocumentSummary | null | undefined;
  readonly onSelectLinkDoc?: ((doc: DocumentSummary | null) => void) | undefined;
}

const QUICK_ADD_PRESETS: readonly {
  readonly value: QuickAddPreset;
  readonly labelKey: "tasks.whenToday" | "tasks.whenTonight" | "tasks.whenTomorrow" | "tasks.whenAnytime";
}[] = [
  { value: "today", labelKey: "tasks.whenToday" },
  { value: "tonight", labelKey: "tasks.whenTonight" },
  { value: "tomorrow", labelKey: "tasks.whenTomorrow" },
  { value: "anytime", labelKey: "tasks.whenAnytime" },
];

function QuickAddDocOptionsList({
  docs,
  onPick,
  preventMouseDown,
}: {
  readonly docs: readonly DocumentSummary[];
  readonly onPick: (doc: DocumentSummary) => void;
  readonly preventMouseDown?: boolean | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      {docs.map((doc) => (
        <button
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent"
          key={doc.id}
          onClick={() => onPick(doc)}
          onMouseDown={preventMouseDown ? (ev) => ev.preventDefault() : undefined}
          type="button"
        >
          <DocumentKindIcon kind={doc.kind} size="xs" />
          <span className="truncate font-medium text-foreground">
            {resolveDocumentDisplayTitle(doc, t("common.untitled"))}
          </span>
        </button>
      ))}
    </>
  );
}

function QuickAddDocLinkPopover({
  open,
  onOpenChange,
  filterQuery,
  onFilterQueryChange,
  matchedDocs,
  selectedLinkDoc,
  onPickDoc,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly filterQuery: string;
  readonly onFilterQueryChange: (value: string) => void;
  readonly matchedDocs: readonly DocumentSummary[];
  readonly selectedLinkDoc: DocumentSummary | null;
  readonly onPickDoc: (doc: DocumentSummary) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("tasks.quickAddLinkDoc")}
            size="icon-sm"
            title={t("tasks.quickAddLinkDoc")}
            type="button"
            variant={selectedLinkDoc ? "secondary" : "outline"}
          />
        }
      >
        <DocumentTextIcon className="size-3.5" />
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-72" viewportClassName="p-2">
        <Input
          autoFocus
          className="mb-1.5"
          onChange={(e) => onFilterQueryChange(e.target.value)}
          placeholder={t("tasks.quickAddDocSearchPlaceholder")}
          size="sm"
          value={filterQuery}
        />
        {matchedDocs.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("tasks.quickAddNoMatchingDocs")}</p>
        ) : (
          <div className="max-h-48 overflow-y-auto">
            <QuickAddDocOptionsList docs={matchedDocs} onPick={onPickDoc} />
          </div>
        )}
      </PopoverPopup>
    </Popover>
  );
}

function QuickAddTitleField({
  form,
  inputRef,
  isSmUp,
  effectiveDocMenuOpen,
  showInlineSuggestions,
  matchedDocs,
  onToggleNoteExpanded,
  onCloseLinkPopover,
  onPickDoc,
}: {
  readonly form: UseFormReturn<{ text: string }>;
  readonly inputRef: React.MutableRefObject<HTMLInputElement | null>;
  readonly isSmUp: boolean;
  readonly effectiveDocMenuOpen: boolean;
  readonly showInlineSuggestions: boolean;
  readonly matchedDocs: readonly DocumentSummary[];
  readonly onToggleNoteExpanded?: (() => void) | undefined;
  readonly onCloseLinkPopover: () => void;
  readonly onPickDoc: (doc: DocumentSummary) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <FormField
      control={form.control}
      name="text"
      render={({ field }) => (
        <FormItem className="relative min-w-0 w-full gap-1 sm:w-auto sm:min-w-[200px] sm:flex-1">
          <FormControl>
            <Input
              {...field}
              className="w-full"
              onKeyDown={(e) => {
                if (e.key === "Enter" && e.shiftKey && !e.nativeEvent.isComposing && onToggleNoteExpanded) {
                  e.preventDefault();
                  onToggleNoteExpanded();
                  return;
                }
                if (e.key === "Escape" && effectiveDocMenuOpen) {
                  e.preventDefault();
                  onCloseLinkPopover();
                }
              }}
              placeholder={isSmUp ? t("tasks.quickAddPlaceholder") : t("tasks.quickAddPlaceholderCompact")}
              ref={(node) => {
                inputRef.current = node;
                field.ref(node);
              }}
              size="sm"
              startAddon={<PlusIcon />}
              title={t("tasks.quickSyntaxHint")}
            />
          </FormControl>
          <FormMessage />
          {showInlineSuggestions && (
            <div
              className="absolute top-full left-0 z-30 mt-1 w-72 rounded-lg border border-border bg-popover p-1 shadow-[var(--inkade-shadow-overlay)]"
              data-inkade-ui-overlay="true"
            >
              <QuickAddDocOptionsList docs={matchedDocs} onPick={onPickDoc} preventMouseDown />
            </div>
          )}
        </FormItem>
      )}
    />
  );
}

export function TasksQuickAddBar(props: TasksQuickAddBarProps): React.ReactElement {
  const {
    form, hasQuickTokens, inputRef, isPending, onPresetChange, onSubmit, parsedQuickSyntax,
    quickAddPreset, watchedText, workspaceDocs = [], noteDraft = "", onNoteDraftChange,
    noteExpanded = false, onToggleNoteExpanded, selectedLinkDoc = null, onSelectLinkDoc,
  } = props;
  const { t } = useInkadeTranslation();
  const isSmUp = useMediaQuery(INKADE_MEDIA_QUERIES.sm);
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkFilterQuery, setLinkFilterQuery] = useState("");

  const inlineDocTrigger = useMemo(() => {
    const detected = detectEditorTrigger(watchedText, watchedText.length);
    if (!detected || (detected.kind !== "mention" && detected.kind !== "wikilink") || /\s/.test(detected.query)) {
      return null;
    }
    return { query: detected.query, startIndex: detected.rangeFrom };
  }, [watchedText]);

  const effectiveDocMenuOpen = linkPopoverOpen || Boolean(inlineDocTrigger && workspaceDocs.length > 0 && onSelectLinkDoc);
  const activeDocQuery = (linkPopoverOpen ? linkFilterQuery : (inlineDocTrigger?.query ?? "")).trim().toLowerCase();
  const matchedDocs = useMemo(() => {
    if (workspaceDocs.length === 0) return [];
    const list = activeDocQuery
      ? workspaceDocs.filter((d) => resolveDocumentDisplayTitle(d, t("common.untitled")).toLowerCase().includes(activeDocQuery))
      : workspaceDocs;
    return list.slice(0, 8);
  }, [activeDocQuery, t, workspaceDocs]);

  const handlePickLinkDoc = (doc: DocumentSummary): void => {
    onSelectLinkDoc?.(doc);
    if (inlineDocTrigger) {
      form.setValue("text", watchedText.slice(0, inlineDocTrigger.startIndex).trimEnd(), { shouldDirty: true });
    }
    setLinkPopoverOpen(false);
    setLinkFilterQuery("");
    inputRef.current?.focus();
  };

  return (
    <form className="flex flex-col gap-1.5 border-b border-border/60 pb-2.5" noValidate onSubmit={onSubmit}>
      <Form {...form}>
        <div className="flex flex-wrap items-start gap-1.5">
          <QuickAddTitleField
            effectiveDocMenuOpen={effectiveDocMenuOpen} form={form} inputRef={inputRef} isSmUp={isSmUp}
            matchedDocs={matchedDocs} onCloseLinkPopover={() => setLinkPopoverOpen(false)}
            onPickDoc={handlePickLinkDoc} onToggleNoteExpanded={onToggleNoteExpanded}
            showInlineSuggestions={Boolean(inlineDocTrigger && !linkPopoverOpen && matchedDocs.length > 0 && onSelectLinkDoc)}
          />
          <SegmentedControl size="sm">
            {QUICK_ADD_PRESETS.map((preset) => (
              <SegmentedControlItem className="text-xs sm:text-xs" key={preset.value} onClick={() => onPresetChange(preset.value)} pressed={quickAddPreset === preset.value}>
                {t(preset.labelKey)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          {onSelectLinkDoc && workspaceDocs.length > 0 && (
            <QuickAddDocLinkPopover
              filterQuery={linkFilterQuery} matchedDocs={matchedDocs}
              onFilterQueryChange={setLinkFilterQuery} onOpenChange={setLinkPopoverOpen}
              onPickDoc={handlePickLinkDoc} open={linkPopoverOpen} selectedLinkDoc={selectedLinkDoc}
            />
          )}
          {onToggleNoteExpanded && (
            <Button aria-label={t("tasks.quickAddNoteToggle")} onClick={onToggleNoteExpanded} size="icon-sm" title={t("tasks.quickAddNoteToggle")} type="button" variant={noteExpanded ? "secondary" : "outline"}>
              <FilePlusIcon className="size-3.5" />
            </Button>
          )}
          <Button disabled={!watchedText.trim() || isPending} size="sm" type="submit">
            <PlusIcon className="size-3.5" />
            <span>{t("tasks.quickAddSubmit")}</span>
          </Button>
        </div>
        {noteExpanded && onNoteDraftChange && (
          <RichMarkdownComposer
            ariaLabel={t("tasks.detailNotesLabel")} minRows={2} onChange={onNoteDraftChange}
            onSubmit={() => {
              if (watchedText.trim() && !isPending) inputRef.current?.form?.requestSubmit();
            }}
            placeholder={t("tasks.quickAddNotePlaceholder")} preset="inline"
            testId="tasks-quick-add-note-composer" value={noteDraft} workspaceDocs={workspaceDocs}
          />
        )}
      </Form>
      <QuickAddSyntaxPreview
        hasQuickTokens={hasQuickTokens}
        onClearLinkDoc={onSelectLinkDoc ? () => onSelectLinkDoc(null) : undefined}
        parsedQuickSyntax={parsedQuickSyntax} selectedLinkDoc={selectedLinkDoc}
      />
    </form>
  );
}
