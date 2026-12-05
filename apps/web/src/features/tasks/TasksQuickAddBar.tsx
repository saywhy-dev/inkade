import {
  formatScheduledStartMin,
  resolveDocumentDisplayTitle,
  type DocumentSummary,
  type ParsedQuickTaskSyntax,
} from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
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
import {
  formatTaskDurationLabel,
  getTaskPriorityLabelKey,
  getTaskRecurrenceLabelKey,
  getTaskSlotLabelKey,
  TASK_PRIORITY_STYLES,
} from "../kanban/task-styles.ts";
import { AddIcon } from "@solar-icons/react/linear/add";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CircleDashedIcon } from "@solar-icons/react/linear/circle-dashed";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { DocumentTextIcon } from "@solar-icons/react/linear/document-text";
import { FileAddIcon } from "@solar-icons/react/linear/file-add";
import { FlagIcon } from "@solar-icons/react/linear/flag";
import { MoonIcon } from "@solar-icons/react/linear/moon";
import { RepeatIcon } from "@solar-icons/react/linear/repeat";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { SunIcon } from "@solar-icons/react/linear/sun";
import type React from "react";
import { useMemo, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import { useMediaQuery } from "usehooks-ts";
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

export function TasksQuickAddBar({
  form,
  hasQuickTokens,
  inputRef,
  isPending,
  onPresetChange,
  onSubmit,
  parsedQuickSyntax,
  quickAddPreset,
  watchedText,
  workspaceDocs = [],
  noteDraft = "",
  onNoteDraftChange,
  noteExpanded = false,
  onToggleNoteExpanded,
  selectedLinkDoc = null,
  onSelectLinkDoc,
}: TasksQuickAddBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isSmUp = useMediaQuery(INKADE_MEDIA_QUERIES.sm);
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkFilterQuery, setLinkFilterQuery] = useState("");

  const inlineDocTrigger = useMemo(() => {
    const match = /(?:^|\s)(@|\[\[)([^\s\]@]*)$/.exec(watchedText);
    if (!match) return null;
    const token = match[1] ?? "@";
    const query = match[2] ?? "";
    return {
      query,
      startIndex: watchedText.length - query.length - token.length,
    };
  }, [watchedText]);

  const effectiveDocMenuOpen = linkPopoverOpen || Boolean(inlineDocTrigger && workspaceDocs.length > 0 && onSelectLinkDoc);
  const activeDocQuery = (linkPopoverOpen ? linkFilterQuery : (inlineDocTrigger?.query ?? "")).trim().toLowerCase();
  const matchedDocs = useMemo(() => {
    if (workspaceDocs.length === 0) return [];
    return (activeDocQuery
      ? workspaceDocs.filter((d) =>
          resolveDocumentDisplayTitle(d, t("common.untitled")).toLowerCase().includes(activeDocQuery),
        )
      : workspaceDocs
    ).slice(0, 8);
  }, [activeDocQuery, t, workspaceDocs]);

  const handlePickLinkDoc = (doc: DocumentSummary): void => {
    onSelectLinkDoc?.(doc);
    if (inlineDocTrigger) {
      const stripped = watchedText.slice(0, inlineDocTrigger.startIndex).trimEnd();
      form.setValue("text", stripped, { shouldDirty: true });
    }
    setLinkPopoverOpen(false);
    setLinkFilterQuery("");
    inputRef.current?.focus();
  };

  return (
    <form
      className="flex flex-col gap-1.5 border-b border-border/60 pb-2.5"
      noValidate
      onSubmit={onSubmit}
    >
      <Form {...form}>
        <div className="flex flex-wrap items-start gap-1.5">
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
                        setLinkPopoverOpen(false);
                      }
                    }}
                    placeholder={
                      isSmUp
                        ? t("tasks.quickAddPlaceholder")
                        : t("tasks.quickAddPlaceholderCompact")
                    }
                    ref={(node) => {
                      inputRef.current = node;
                      field.ref(node);
                    }}
                    size="sm"
                    startAddon={<AddIcon />}
                    title={t("tasks.quickSyntaxHint")}
                  />
                </FormControl>
                <FormMessage />
                {inlineDocTrigger && !linkPopoverOpen && matchedDocs.length > 0 && onSelectLinkDoc && (
                  <div
                    className="absolute top-full left-0 z-30 mt-1 w-72 rounded-lg border border-border bg-popover p-1 shadow-[var(--inkade-shadow-overlay)]"
                    data-inkade-ui-overlay="true"
                  >
                    {matchedDocs.map((doc) => (
                      <button
                        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent"
                        key={doc.id}
                        onClick={() => handlePickLinkDoc(doc)}
                        onMouseDown={(ev) => ev.preventDefault()}
                        type="button"
                      >
                        <DocumentKindIcon kind={doc.kind} size="xs" />
                        <span className="truncate font-medium text-foreground">
                          {resolveDocumentDisplayTitle(doc, t("common.untitled"))}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </FormItem>
            )}
          />
          <SegmentedControl size="sm">
            {(["today", "tonight", "tomorrow", "anytime"] as const).map((preset) => (
              <SegmentedControlItem
                className="text-xs sm:text-xs"
                key={preset}
                onClick={() => onPresetChange(preset)}
                pressed={quickAddPreset === preset}
              >
                {preset === "today"
                  ? t("tasks.whenToday")
                  : preset === "tonight"
                    ? t("tasks.whenTonight")
                    : preset === "tomorrow"
                      ? t("tasks.whenTomorrow")
                      : t("tasks.whenAnytime")}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          {onSelectLinkDoc && workspaceDocs.length > 0 && (
            <Popover onOpenChange={setLinkPopoverOpen} open={linkPopoverOpen}>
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
                  onChange={(e) => setLinkFilterQuery(e.target.value)}
                  placeholder={t("tasks.quickAddDocSearchPlaceholder")}
                  size="sm"
                  value={linkFilterQuery}
                />
                {matchedDocs.length === 0 ? (
                  <p className="px-2 py-1.5 text-xs text-muted-foreground">
                    {t("tasks.quickAddNoMatchingDocs")}
                  </p>
                ) : (
                  <div className="max-h-48 overflow-y-auto">
                    {matchedDocs.map((doc) => (
                      <button
                        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent"
                        key={doc.id}
                        onClick={() => handlePickLinkDoc(doc)}
                        type="button"
                      >
                        <DocumentKindIcon kind={doc.kind} size="xs" />
                        <span className="truncate font-medium text-foreground">
                          {resolveDocumentDisplayTitle(doc, t("common.untitled"))}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </PopoverPopup>
            </Popover>
          )}
          {onToggleNoteExpanded && (
            <Button
              aria-label={t("tasks.quickAddNoteToggle")}
              onClick={onToggleNoteExpanded}
              size="icon-sm"
              title={t("tasks.quickAddNoteToggle")}
              type="button"
              variant={noteExpanded ? "secondary" : "outline"}
            >
              <FileAddIcon className="size-3.5" />
            </Button>
          )}
          <Button disabled={!watchedText.trim() || isPending} size="sm" type="submit">
            <AddIcon className="size-3.5" />
            <span>{t("tasks.quickAddSubmit")}</span>
          </Button>
        </div>
        {noteExpanded && onNoteDraftChange && (
          <RichMarkdownComposer
            ariaLabel={t("tasks.detailNotesLabel")}
            minRows={2}
            onChange={onNoteDraftChange}
            onSubmit={() => {
              if (watchedText.trim() && !isPending) {
                inputRef.current?.form?.requestSubmit();
              }
            }}
            placeholder={t("tasks.quickAddNotePlaceholder")}
            preset="inline"
            testId="tasks-quick-add-note-composer"
            value={noteDraft}
            workspaceDocs={workspaceDocs}
          />
        )}
      </Form>

      {(hasQuickTokens || selectedLinkDoc) && (
        <div
          className="flex flex-wrap items-center gap-1.5 px-1 text-[11px]"
          data-testid="quick-syntax-preview"
        >
          {selectedLinkDoc && onSelectLinkDoc && (
            <Badge className="gap-1" size="sm" variant="info">
              <DocumentTextIcon className="size-3" />
              <span className="max-w-44 truncate">
                {t("tasks.quickAddLinkedDocLabel", {
                  title: resolveDocumentDisplayTitle(selectedLinkDoc, t("common.untitled")),
                })}
              </span>
              <button
                aria-label={t("tasks.quickAddClearDocAria")}
                className="inline-flex cursor-pointer items-center text-current/80 hover:text-current"
                onClick={() => onSelectLinkDoc(null)}
                type="button"
              >
                <CloseIcon className="size-2.5" />
              </button>
            </Badge>
          )}
          {hasQuickTokens && (
            <>
              <span className="inline-flex items-center gap-1 font-medium text-muted-foreground">
                <SparklesIcon className="size-3 text-primary" />
                <span>{t("tasks.quickSyntaxDetected")}</span>
              </span>
              {parsedQuickSyntax.priority && parsedQuickSyntax.priority !== "none" && (
                <span
                  className={cn(
                    "inline-flex h-5 items-center gap-1 rounded-md border px-1.5 text-[11px] font-semibold",
                    TASK_PRIORITY_STYLES[parsedQuickSyntax.priority].pillClass,
                  )}
                >
                  <FlagIcon className="size-2.5" />
                  <span>{t(getTaskPriorityLabelKey(parsedQuickSyntax.priority, true))}</span>
                </span>
              )}
          {parsedQuickSyntax.scheduledDate !== undefined && (
            <Badge size="sm" variant="info">
              {parsedQuickSyntax.scheduledDate === null ? (
                <>
                  <CircleDashedIcon className="size-3" />
                  <span>{t("tasks.anytimeBadge")}</span>
                </>
              ) : (
                <>
                  <CalendarIcon className="size-3" />
                  <span className="font-mono">{parsedQuickSyntax.scheduledDate}</span>
                </>
              )}
            </Badge>
          )}
          {parsedQuickSyntax.scheduledSlot && (
            <Badge size="sm" variant="secondary">
              {parsedQuickSyntax.scheduledSlot === "morning" ? (
                <SunIcon className="size-3 text-amber-500" />
              ) : parsedQuickSyntax.scheduledSlot === "evening" ? (
                <MoonIcon className="size-3 text-indigo-500" />
              ) : (
                <ClockCircleIcon className="size-3 text-sky-500" />
              )}
              <span>{t(getTaskSlotLabelKey(parsedQuickSyntax.scheduledSlot))}</span>
            </Badge>
          )}
          {parsedQuickSyntax.durationMin !== undefined && (
            <Badge className="font-mono tabular-nums" size="sm" variant="outline">
              <ClockCircleIcon className="size-3" />
              <span>{formatTaskDurationLabel(parsedQuickSyntax.durationMin, t)}</span>
            </Badge>
          )}
          {parsedQuickSyntax.scheduledStartMin !== undefined && (
            <Badge className="font-mono tabular-nums" size="sm" variant="secondary">
              <ClockCircleIcon className="size-3 text-primary" />
              <span>{formatScheduledStartMin(parsedQuickSyntax.scheduledStartMin)}</span>
            </Badge>
          )}
          {parsedQuickSyntax.dueDate && (
            <Badge className="font-mono" size="sm" variant="outline">
              <span>{t("tasks.dueBadge", { date: parsedQuickSyntax.dueDate })}</span>
            </Badge>
          )}
          {parsedQuickSyntax.recurrenceRule && (
            <Badge size="sm" variant="outline">
              <RepeatIcon className="size-3" />
              <span>{t(getTaskRecurrenceLabelKey(parsedQuickSyntax.recurrenceRule))}</span>
            </Badge>
          )}
            </>
          )}
        </div>
      )}
    </form>
  );
}
