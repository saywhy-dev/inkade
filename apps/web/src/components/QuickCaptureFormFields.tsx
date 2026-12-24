import {
  asSpaceId,
  AUDIO_TRANSCRIBE_MODES,
  AUDIO_TRANSCRIBE_TARGETS,
  DOCUMENT_TITLE_MAX_LENGTH,
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS,
  TASK_TITLE_MAX_LENGTH,
  type DocumentRecord,
  type SpaceId,
  type WorkspaceTagEntry,
} from "@inkade/core";
import { parseQuickTaskSyntax } from "@inkade/core/schedule-runtime";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { detectPlatform } from "@tanstack/react-hotkeys";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeTags } from "@inkade/client-runtime";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import {
  Badge, Button, cn, FormControl, FormField, FormItem, FormMessage, Input,
  isImeReactKeyEvent, SpaceIcon, Spinner, TagChipsInput, TagPill, type TagSuggestionItem,
} from "@inkade/ui";
import {
  ArrowRightIcon, CheckCircleIcon, GlobeIcon, Link2Icon, SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseCaptureTags } from "../features/capture/quick-capture-core.ts";
import { hasQuickCaptureDraftText } from "../features/capture/quick-capture-storage.ts";
import { resolveTagSemanticHue } from "../features/docs/DocumentTagComboPicker.tsx";
import { getTodayDailyDate } from "../features/shell/dates.ts";
import { SpacePicker } from "../features/shell/pickers/SpacePicker.tsx";
import { TaskComposerTokenChips } from "../features/tasks/composer/TaskComposerTokenChips.tsx";
import { aggregateTagCounts } from "./shell/workspace-documents.ts";
import { VoiceCaptureBar } from "./VoiceCaptureBar.tsx";
import { ComposerAttachmentTray } from "./quick-capture/composer-attachment-tray.tsx";
import { QuickCaptureChipBar } from "./quick-capture/composer-controls.tsx";
import { resolveQuickCaptureTaskIntent } from "./quick-capture/quick-capture-task-intent.ts";
import {
  QuickCaptureDisclosure, useQuickCaptureActions, useQuickCaptureAttachments, useQuickCaptureDraft,
} from "./quick-capture/quick-capture-context.tsx";
import { isImageAttachment } from "./quick-capture/quick-capture-types.ts";

function QuickCaptureTaskTokenChips(): React.ReactElement | null {
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const intent = useMemo(
    () =>
      resolveQuickCaptureTaskIntent({
        values: {
          title: draft.title,
          priority: draft.priority,
          scheduledDate: draft.scheduledDate,
          scheduledSlot: draft.scheduledSlot,
          tagsText: draft.tagsText,
        },
        referenceDate: getTodayDailyDate(),
        dismissedTokenIds: draft.taskDismissedTokenIds,
      }),
    [draft.priority, draft.scheduledDate, draft.scheduledSlot, draft.tagsText, draft.taskDismissedTokenIds, draft.title],
  );
  if (draft.intent !== QUICK_CAPTURE_INTENTS.byKey.Task) return null;
  return (
    <TaskComposerTokenChips
      className="px-0.5"
      dismissedTokenIds={draft.taskDismissedTokenIds}
      onDismiss={(tokenId) => actions.setTaskTokenDismissed(tokenId, true)}
      onRestore={(tokenId) => actions.setTaskTokenDismissed(tokenId, false)}
      tokens={intent.tokens}
    />
  );
}

function QuickCaptureTitleField({ showTitle }: { readonly showTitle: boolean }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const titlePlaceholder =
    draft.intent === QUICK_CAPTURE_INTENTS.byKey.Task ? t("composer.titleTaskPlaceholder") : t("composer.titleNotePlaceholder");
  const maxTitleLength =
    draft.intent === QUICK_CAPTURE_INTENTS.byKey.Task
      ? TASK_TITLE_MAX_LENGTH
      : DOCUMENT_TITLE_MAX_LENGTH;

  return (
    <QuickCaptureDisclosure open={showTitle}>
      <FormField
        control={draft.form.control}
        name="title"
        render={({ field }) => (
          <FormItem className="w-full gap-1">
            <FormControl>
              <Input
                {...field}
                aria-label={titlePlaceholder}
                autoFocus={draft.intent === QUICK_CAPTURE_INTENTS.byKey.Task}
                className="w-full px-0.5 text-base font-semibold text-foreground placeholder:text-muted-foreground/70"
                data-testid="quick-capture-title-input"
                maxLength={maxTitleLength}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  field.onChange(nextValue);
                  if (draft.intent !== QUICK_CAPTURE_INTENTS.byKey.Task || draft.taskDismissedTokenIds.length === 0) return;
                  const liveIds = new Set(
                    parseQuickTaskSyntax(nextValue, new Date(`${getTodayDailyDate()}T12:00:00`)).tokens.map(
                      (token) => token.id,
                    ),
                  );
                  for (const tokenId of draft.taskDismissedTokenIds) {
                    if (!liveIds.has(tokenId)) actions.setTaskTokenDismissed(tokenId, false);
                  }
                }}
                onKeyDown={(event) => {
                  if (isImeReactKeyEvent(event)) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    actions.composerRef.current?.focus();
                  }
                }}
                placeholder={titlePlaceholder}
                ref={(el) => {
                  field.ref(el);
                  actions.titleInputRef.current = el;
                }}
                unstyled
                value={field.value}
              />
            </FormControl>
            <QuickCaptureTaskTokenChips />
            <FormMessage />
          </FormItem>
        )}
      />
    </QuickCaptureDisclosure>
  );
}

function resolveBodyPlaceholder(
  intent: ReturnType<typeof useQuickCaptureDraft>["intent"],
  destination: ReturnType<typeof useQuickCaptureDraft>["destination"],
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (intent === QUICK_CAPTURE_INTENTS.byKey.Task) return t("composer.bodyTaskPlaceholder");
  if (destination === QUICK_CAPTURE_DESTINATIONS.byKey.Inbox) {
    return t("desktop.contentPlaceholder", {
      modKey: detectPlatform() === "mac" ? "⌘" : "Ctrl",
    });
  }
  return t("dialogs.thoughtPlaceholder");
}

function QuickCaptureBodyField(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const attachments = useQuickCaptureAttachments();
  const actions = useQuickCaptureActions();

  const uploadingItems = attachments.items.filter((item) => item.status === "uploading");
  const uploadingOnlyImages =
    uploadingItems.length > 0 && uploadingItems.every((item) => isImageAttachment(item.mimeType, item.filename));

  return (
    <FormField
      control={draft.form.control}
      name="text"
      render={({ field }) => (
        <FormItem className={cn("w-full gap-1.5", draft.expanded && "min-h-0 flex-1")}>
          <div
            className={cn(
              "w-full rounded-md transition-colors duration-[var(--duration-quick)]",
              draft.expanded && "flex min-h-0 flex-1 flex-col",
              draft.isDraggingFiles && "bg-primary/5",
            )}
          >
            <FormControl>
              <RichMarkdownComposer
                ariaLabel={t("dialogs.thoughtLabel")}
                autoFocus={draft.intent !== QUICK_CAPTURE_INTENTS.byKey.Task}
                className={cn(
                  draft.isDraggingFiles && "border-primary",
                  draft.expanded && "min-h-0 flex-1",
                )}
                minHeightClassName={draft.expanded ? "min-h-[320px]" : undefined}
                minRows={draft.expanded ? 12 : draft.intent === QUICK_CAPTURE_INTENTS.byKey.Note && draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Daily ? 3 : 4}
                onChange={(md) => field.onChange(md)}
                onFetchUrlTitle={actions.handleComposerFetchUrlTitle}
                onIngestUrl={actions.handleComposerIngestUrl}
                onSubmit={() => void actions.handleCreateIntent("create")}
                onUploadFile={actions.handleComposerUploadFile}
                placeholder={resolveBodyPlaceholder(draft.intent, draft.destination, t)}
                preset="composer"
                ref={actions.composerRef}
                spaces={draft.activeSpaces}
                surfaceClassName={cn(
                  "transition-[min-height] duration-[var(--duration-slow)] ease-[var(--ease-emphasized)] motion-reduce:transition-none",
                  draft.expanded && "flex-1",
                )}
                templates={draft.composerTemplates}
                testId="quick-capture-composer"
                value={field.value}
                variant="borderless"
                workspaceDocs={draft.composerDocs}
              />
            </FormControl>
          </div>
          {attachments.uploading ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-primary">
              <Spinner className="size-3" size="xs" />
              <span>{uploadingOnlyImages ? t("dialogs.uploadingImage") : t("composer.uploadingAttachments")}</span>
            </span>
          ) : null}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

const EMPTY_WORKSPACE_TAGS: readonly WorkspaceTagEntry[] = [];

function QuickCaptureTagRegistryReader({ onTags }: { readonly onTags: (tags: readonly WorkspaceTagEntry[]) => void }): null {
  const tagsQuery = useInkadeTags();
  useEffect(() => {
    if (Array.isArray(tagsQuery.data)) onTags(tagsQuery.data);
  }, [onTags, tagsQuery.data]);
  return null;
}

function QuickCaptureOptionalFields({
  tagsFieldVisible, urlFieldVisible, tagSuggestions, workspaceTags,
}: {
  readonly tagsFieldVisible: boolean; readonly urlFieldVisible: boolean;
  readonly tagSuggestions: readonly TagSuggestionItem[]; readonly workspaceTags: readonly WorkspaceTagEntry[];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const selectedTags = parseCaptureTags(draft.tagsText);

  return (
    <>
      <QuickCaptureDisclosure open={tagsFieldVisible}>
        <FormField
          control={draft.form.control}
          name="tagsText"
          render={() => (
            <FormItem className="w-full gap-1">
              <FormControl>
                <TagChipsInput
                  id="quick-capture-tags-input"
                  onChange={(next) => draft.form.setValue("tagsText", next.join(", "), { shouldDirty: true })}
                  placeholder={t("dialogs.quickCaptureTagsPlaceholder")}
                  ref={actions.tagsInputRef}
                  renderTag={(tag, onRemove) => (
                    <TagPill
                      color={resolveTagSemanticHue(tag, workspaceTags)}
                      onRemove={onRemove}
                      removeLabel={t("document.removeTagAria", { tag })}
                      size="sm"
                      tag={tag}
                    />
                  )}
                  suggestions={tagSuggestions}
                  tags={selectedTags}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </QuickCaptureDisclosure>

      <QuickCaptureDisclosure open={urlFieldVisible}>
        <FormField
          control={draft.form.control} name="sourceUrl"
          render={({ field }) => (
            <FormItem className="w-full gap-1">
              <FormControl>
                <Input
                  {...field} aria-label={t("dialogs.sourceUrlOptional")} className="w-full"
                  onChange={(e) => { field.onChange(e); actions.setIngestedResult(null); }}
                  placeholder="https://..." size="sm" startAddon={<Link2Icon />} type="url"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </QuickCaptureDisclosure>
    </>
  );
}

function QuickCaptureUrlBanner({ onNavigateDoc }: { readonly onNavigateDoc: (docId: string) => void }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const selectedIngestSpace = draft.activeSpaces.find((s) => s.id === draft.ingestSpaceId) ?? null;
  const ingestedResult = draft.ingestedResult;

  return (
    <QuickCaptureDisclosure open={Boolean(draft.detectedUrl)}>
      <div className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-muted/35 px-2.5 py-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 text-xs">
            <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="font-medium text-foreground">{t("dialogs.detectedUrlLabel")}</span>
            {draft.detectedDomain ? <Badge size="sm" variant="outline">{draft.detectedDomain}</Badge> : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {!(draft.intent === QUICK_CAPTURE_INTENTS.byKey.Note && draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Inbox) ? (
              <SpacePicker
                align="end"
                ariaLabel={t("dialogs.ingestTargetSpaceLabel")}
                onChange={(val) => actions.setIngestSpaceId(val)}
                side="top"
                spaces={draft.activeSpaces}
                trigger={
                  <Button aria-label={t("dialogs.ingestTargetSpaceLabel")} size="xs" type="button" variant="outline">
                    {selectedIngestSpace ? (
                      <>
                        <SpaceIcon color={selectedIngestSpace.color} icon={selectedIngestSpace.icon} size="xs" />
                        <span className="max-w-24 truncate">{selectedIngestSpace.name}</span>
                      </>
                    ) : (
                      <span>{t("dialogs.ingestTargetSpaceLabel")}</span>
                    )}
                  </Button>
                }
                value={draft.ingestSpaceId || draft.defaultInboxSpaceId}
              />
            ) : null}
            <Button
              disabled={draft.ingestUrlPending} loading={draft.ingestUrlPending}
              onClick={() => draft.detectedUrl && actions.onIngestUrl(draft.detectedUrl)}
              size="xs" type="button" variant="outline"
            >
              <SparklesIcon />
              {draft.ingestUrlPending ? t("dialogs.ingestingUrlBtn") : t("dialogs.ingestUrlBtn")}
            </Button>
          </div>
        </div>
        {ingestedResult ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-primary/15 pt-2 text-xs">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success-text" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-foreground">{ingestedResult.document.title}</p>
                <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                  {t("dialogs.ingestSuccessMeta", {
                    images: ingestedResult.mirroredImages,
                    space: draft.activeSpaces.find((s) => s.id === ingestedResult.document.spaceId)?.name ?? ingestedResult.document.spaceId,
                  })}
                </p>
              </div>
            </div>
            <Button onClick={() => onNavigateDoc(ingestedResult.document.id)} size="xs" type="button" variant="outline">
              {t("dialogs.openIngestedDoc")}
              <ArrowRightIcon />
            </Button>
          </div>
        ) : null}
      </div>
    </QuickCaptureDisclosure>
  );
}

function QuickCaptureDestinationSummary({
  selectedSpaceId,
}: {
  readonly selectedSpaceId: SpaceId;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const spaceName =
    draft.activeSpaces.find((space) => space.id === selectedSpaceId)?.name ??
    draft.activeSpaces[0]?.name ??
    t("inbox.title");
  const inboxSpaceName =
    draft.activeSpaces.find((space) => space.id === draft.defaultInboxSpaceId)?.name ??
    t("inbox.title");
  const projectName = draft.projectId
    ? draft.activeProjects.find((project) => project.id === draft.projectId)?.name
    : undefined;

  let label: string;
  if (draft.intent === QUICK_CAPTURE_INTENTS.byKey.Task) {
    label = projectName
      ? t("composer.destinationTaskProject", { space: spaceName, project: projectName })
      : t("composer.destinationTask", { space: spaceName });
  } else if (draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Daily) {
    label = t("composer.destinationDaily", { date: draft.targetDailyDate });
  } else if (draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Inbox) {
    label = t("composer.destinationInbox", { space: inboxSpaceName });
  } else {
    label = t("composer.destinationDoc", { space: spaceName });
  }

  return (
    <p
      className="truncate px-0.5 text-[11px] font-medium text-muted-foreground"
      data-testid="quick-capture-destination"
    >
      {label}
    </p>
  );
}

/** Progressive-disclosure body of the unified creation composer. */
export function QuickCaptureFormFields({
  onNavigateDoc,
}: {
  readonly onNavigateDoc: (docId: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceClipDoc, setVoiceClipDoc] = useState<DocumentRecord | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [workspaceTags, setWorkspaceTags] = useState<readonly WorkspaceTagEntry[]>(EMPTY_WORKSPACE_TAGS);
  const handleLoadedTags = useCallback((next: readonly WorkspaceTagEntry[]) => setWorkspaceTags(next), []);
  const sdkCtx = useOptionalInkadeSdkContext();
  const draft = useQuickCaptureDraft();
  const attachments = useQuickCaptureAttachments();
  const actions = useQuickCaptureActions();
  const urlFieldVisible = draft.showUrlField || Boolean(draft.sourceUrl.trim());
  const tagsFieldVisible = draft.showTagsField || Boolean(draft.tagsText.trim());
  const selectedSpaceId = (draft.spaceId || draft.defaultWritableSpaceId) as SpaceId;
  const isDailyNote =
    draft.intent === QUICK_CAPTURE_INTENTS.byKey.Note &&
    draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Daily;
  const isStructuredDraft =
    draft.intent === QUICK_CAPTURE_INTENTS.byKey.Task ||
    draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Space;
  const hasLiveDraft =
    draft.hasDraftContent ||
    attachments.items.length > 0 ||
    hasQuickCaptureDraftText({
      title: draft.title,
      text: draft.text,
      sourceUrl: draft.sourceUrl,
      tagsText: draft.tagsText,
    });
  const liveDraftStateRef = useRef({
    hasDraftContent: false,
    hasAttachments: false,
    isDailyOrStructured: false,
  });
  useLayoutEffect(() => {
    liveDraftStateRef.current = {
      hasDraftContent: draft.hasDraftContent,
      hasAttachments: attachments.items.length > 0,
      isDailyOrStructured: isDailyNote || isStructuredDraft,
    };
  }, [attachments.items.length, draft.hasDraftContent, isDailyNote, isStructuredDraft]);
  useEffect(() => {
    if (!hasLiveDraft && !isDailyNote && !isStructuredDraft && voiceClipDoc) {
      setVoiceClipDoc(null);
    }
  }, [hasLiveDraft, isDailyNote, isStructuredDraft, voiceClipDoc]);
  const voiceAppendToDraft = isDailyNote || isStructuredDraft || hasLiveDraft;
  const voiceTargetSpaceId =
    (draft.intent === QUICK_CAPTURE_INTENTS.byKey.Task || draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Space) && draft.spaceId
      ? asSpaceId(draft.spaceId)
      : draft.defaultInboxSpaceId;
  const showTitle =
    draft.intent === QUICK_CAPTURE_INTENTS.byKey.Task ||
    draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Space;
  const tagSuggestions = useMemo<readonly TagSuggestionItem[]>(() => {
    if (workspaceTags.length > 0) {
      return [...workspaceTags]
        .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.tagKey.localeCompare(b.tagKey)))
        .slice(0, 24)
        .map((entry) => ({ tag: entry.displayName || entry.tagKey, count: entry.count }));
    }
    return aggregateTagCounts(draft.composerDocs)
      .slice(0, 24)
      .map((item) => ({ tag: item.tag, count: item.count }));
  }, [draft.composerDocs, workspaceTags]);

  return (
    <>
      {sdkCtx?.client ? <QuickCaptureTagRegistryReader onTags={handleLoadedTags} /> : null}
      <QuickCaptureDestinationSummary selectedSpaceId={selectedSpaceId} />
      <QuickCaptureTitleField showTitle={showTitle} />
      <QuickCaptureBodyField />

      <input
        className="hidden"
        data-testid="quick-capture-attach-input"
        multiple
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length > 0) void actions.uploadFiles(files);
        }}
        ref={actions.attachInputRef}
        type="file"
      />

      <ComposerAttachmentTray />

      <QuickCaptureChipBar
        moreOpen={moreOpen}
        onToggleMore={() => setMoreOpen((prev) => !prev)}
        onToggleVoice={() => setVoiceOpen((prev) => !prev)}
        selectedSpaceId={selectedSpaceId}
        tagsFieldVisible={tagsFieldVisible}
        urlFieldVisible={urlFieldVisible}
        voiceOpen={voiceOpen}
      />

      <QuickCaptureDisclosure open={voiceOpen}>
        <VoiceCaptureBar
          dailyDate={isDailyNote ? draft.targetDailyDate : undefined}
          onClose={() => setVoiceOpen(false)}
          onTranscribed={(res, meta) => {
            const liveState = liveDraftStateRef.current;
            const liveHasDraft =
              liveState.hasDraftContent ||
              liveState.hasAttachments ||
              liveState.isDailyOrStructured ||
              hasQuickCaptureDraftText(draft.form.getValues());
            if (res.document) {
              if (!liveHasDraft) {
                onNavigateDoc(res.document.id);
                return;
              }
              // User added text/attachments or changed destination while an empty-Inbox clip
              // upload was in flight: keep the live draft intact and surface the saved clip.
              setVoiceClipDoc(res.document);
              return;
            }
            const prev = draft.form.getValues("text");
            if (res.mode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes && res.formattedMarkdown) {
              const submitted = (meta?.userNotesMarkdown ?? "").trim();
              if (prev.trim() === submitted) {
                draft.form.setValue("text", res.formattedMarkdown, { shouldDirty: true });
                return;
              }
              const suffix = res.downloadUrl
                ? `${res.text}\n\n[voice](${res.downloadUrl})`
                : res.text;
              if (suffix) {
                draft.form.setValue("text", prev ? `${prev}\n\n${suffix}` : suffix, {
                  shouldDirty: true,
                });
              }
              return;
            }
            const addition = res.formattedMarkdown || res.text;
            if (addition) {
              draft.form.setValue("text", prev ? `${prev}\n\n${addition}` : addition, {
                shouldDirty: true,
              });
            }
          }}
          spaceId={isDailyNote ? undefined : voiceTargetSpaceId}
          target={
            voiceAppendToDraft
              ? AUDIO_TRANSCRIBE_TARGETS.byKey.Transcript
              : AUDIO_TRANSCRIBE_TARGETS.byKey.Clip
          }
          userNotesMarkdown={draft.text}
        />
      </QuickCaptureDisclosure>

      {voiceClipDoc ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/20 bg-muted/35 px-2.5 py-1.5 text-xs"
          data-testid="quick-capture-voice-clip-receipt"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <CheckCircleIcon className="size-3.5 shrink-0 text-success-text" />
            <span className="truncate font-medium text-foreground">{voiceClipDoc.title}</span>
          </div>
          <Button
            onClick={() => {
              const targetId = voiceClipDoc.id;
              setVoiceClipDoc(null);
              onNavigateDoc(targetId);
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            {t("dialogs.openIngestedDoc")}
            <ArrowRightIcon />
          </Button>
        </div>
      ) : null}

      <QuickCaptureOptionalFields
        tagSuggestions={tagSuggestions}
        tagsFieldVisible={tagsFieldVisible}
        urlFieldVisible={urlFieldVisible}
        workspaceTags={workspaceTags}
      />
      <QuickCaptureUrlBanner onNavigateDoc={onNavigateDoc} />
    </>
  );
}
