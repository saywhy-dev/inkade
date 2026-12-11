import {
  asProjectId,
  asSpaceId,
  asWorkflowStateId,
  type ParsedQuickTaskSyntax,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
  INKADE_MEDIA_QUERIES,
  Input,
  OptionalSelect,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import { FilePlusIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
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
  readonly spaces?: readonly Space[] | undefined;
  readonly projects?: readonly ProjectRecord[] | undefined;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly selectedSpaceId?: SpaceId | null | undefined;
  readonly onSelectSpaceId?: ((spaceId: SpaceId | null) => void) | undefined;
  readonly selectedProjectId?: ProjectId | null | undefined;
  readonly onSelectProjectId?: ((projectId: ProjectId | null) => void) | undefined;
  readonly selectedStatusId?: WorkflowStateId | null | undefined;
  readonly onSelectStatusId?: ((statusId: WorkflowStateId | null) => void) | undefined;
  readonly noteDraft?: string | undefined;
  readonly onNoteDraftChange?: ((md: string) => void) | undefined;
  readonly noteExpanded?: boolean | undefined;
  readonly onToggleNoteExpanded?: (() => void) | undefined;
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

export function TasksQuickAddBar(props: TasksQuickAddBarProps): React.ReactElement {
  const {
    form, hasQuickTokens, inputRef, isPending, onPresetChange, onSubmit, parsedQuickSyntax,
    quickAddPreset, watchedText, spaces = [], projects = [], workflowStates = [],
    selectedSpaceId = null, onSelectSpaceId, selectedProjectId = null, onSelectProjectId,
    selectedStatusId = null, onSelectStatusId, noteDraft = "", onNoteDraftChange,
    noteExpanded = false, onToggleNoteExpanded,
  } = props;
  const { t } = useInkadeTranslation();
  const isSmUp = useMediaQuery(INKADE_MEDIA_QUERIES.sm);
  const activeSpaces = spaces.filter((s) => s.archivedAt === null);
  const activeProjects = projects.filter((p) => p.archivedAt === null);
  const resolvedSpaceId = selectedSpaceId ?? activeSpaces[0]?.id ?? "";

  return (
    <form className="flex flex-col gap-1.5 border-b border-border/60 pb-2.5" noValidate onSubmit={onSubmit}>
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
                      }
                    }}
                    placeholder={isSmUp ? t("tasks.quickAddPlaceholder") : t("tasks.quickAddPlaceholderCompact")}
                    ref={(node) => { inputRef.current = node; field.ref(node); }}
                    size="sm"
                    startAddon={<PlusIcon />}
                    title={t("tasks.quickSyntaxHint")}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <SegmentedControl size="sm">
            {QUICK_ADD_PRESETS.map((preset) => (
              <SegmentedControlItem className="text-xs sm:text-xs" key={preset.value} onClick={() => onPresetChange(preset.value)} pressed={quickAddPreset === preset.value}>
                {t(preset.labelKey)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          {onSelectSpaceId && activeSpaces.length > 0 && resolvedSpaceId ? (
            <Select onValueChange={(v) => v && onSelectSpaceId(asSpaceId(v))} value={resolvedSpaceId}>
              <SelectTrigger aria-label={t("projects.spaceLabel")} className="h-8 w-28 text-xs" size="sm"><SelectValue>{activeSpaces.find((s) => s.id === resolvedSpaceId)?.name ?? ""}</SelectValue></SelectTrigger>
              <SelectPopup>{activeSpaces.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectPopup>
            </Select>
          ) : null}
          {onSelectProjectId && activeProjects.length > 0 ? (
            <OptionalSelect ariaLabel={t("tasks.projectLabel")} className="w-32 text-xs" emptyLabel={t("tasks.noProjectOption")} onValueChange={(next) => onSelectProjectId(next ? asProjectId(next) : null)} options={activeProjects.map((p) => ({ value: p.id, label: `${p.keyPrefix} · ${p.name}` }))} placeholder={t("tasks.projectLabel")} size="sm" value={selectedProjectId} />
          ) : null}
          {onSelectStatusId && workflowStates.length > 0 ? (
            <OptionalSelect ariaLabel={t("tasks.workflowStatusLabel")} className="w-28 text-xs" emptyLabel={t("common.none")} onValueChange={(next) => onSelectStatusId(next ? asWorkflowStateId(next) : null)} options={workflowStates.map((w) => ({ value: w.id, label: w.name }))} placeholder={t("tasks.workflowStatusLabel")} size="sm" value={selectedStatusId} />
          ) : null}
          {onToggleNoteExpanded && (
            <Button aria-label={t("tasks.quickAddNoteToggle")} onClick={onToggleNoteExpanded} size="icon-sm" title={t("tasks.quickAddNoteToggle")} type="button" variant={noteExpanded ? "secondary" : "outline"}><FilePlusIcon className="size-3.5" /></Button>
          )}
          <Button disabled={!watchedText.trim() || isPending} size="sm" type="submit"><PlusIcon className="size-3.5" /><span>{t("tasks.quickAddSubmit")}</span></Button>
        </div>
        {noteExpanded && onNoteDraftChange && (
          <RichMarkdownComposer ariaLabel={t("tasks.detailNotesLabel")} minRows={2} onChange={onNoteDraftChange} onSubmit={() => { if (watchedText.trim() && !isPending) inputRef.current?.form?.requestSubmit(); }} placeholder={t("tasks.quickAddNotePlaceholder")} preset="inline" spaces={spaces} testId="tasks-quick-add-note-composer" value={noteDraft} />
        )}
      </Form>
      <QuickAddSyntaxPreview hasQuickTokens={hasQuickTokens} parsedQuickSyntax={parsedQuickSyntax} selectedLinkDoc={null} />
    </form>
  );
}
