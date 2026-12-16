import { asSpaceId, parseQuickTaskSyntax, stripTagPrefix, type SpaceId, type WorkspaceTagEntry } from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeTags, useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import {
  Badge, Button, cn, FormControl, FormField, FormItem, FormMessage, Input,
  SpaceIcon, Spinner, TagPill, isSemanticHue, type SemanticHue,
} from "@inkade/ui";
import {
  ArrowRightIcon, CheckCircleIcon, CloseIcon, GlobeIcon, HashtagIcon, Link2Icon, SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { parseCaptureTags } from "../features/capture/quick-capture-core.ts";
import { getTodayDailyDate } from "../features/shell/dates.ts";
import { TaskComposerTokenChips } from "../features/tasks/composer/TaskComposerTokenChips.tsx";
import { EntityPickerPopover } from "../features/shell/EntityPickerPopover.tsx";
import { aggregateTagCounts } from "./shell/workspace-documents.ts";
import { VoiceCaptureBar } from "./VoiceCaptureBar.tsx";
import { ComposerAttachmentTray } from "./quick-capture/composer-attachment-tray.tsx";
import { TagsPickerChip } from "./quick-capture/composer-chips.tsx";
import { QuickCaptureChipBar } from "./quick-capture/composer-controls.tsx";
import { resolveQuickCaptureTaskIntent } from "./quick-capture/quick-capture-task-intent.ts";
import {
  QuickCaptureDisclosure, useQuickCaptureActions, useQuickCaptureAttachments, useQuickCaptureDraft,
} from "./quick-capture/quick-capture-context.tsx";
import { isImageAttachment, removeTagText } from "./quick-capture/quick-capture-types.ts";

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
  if (draft.mode !== "task") return null;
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
    draft.mode === "task" ? t("composer.titleTaskPlaceholder") : t("composer.titleNotePlaceholder");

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
                autoFocus
                className="w-full px-0.5 text-base font-semibold text-foreground placeholder:text-muted-foreground/70"
                data-testid="quick-capture-title-input"
                onChange={(event) => {
                  const nextValue = event.target.value;
                  field.onChange(nextValue);
                  if (draft.mode !== "task" || draft.taskDismissedTokenIds.length === 0) return;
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
  mode: ReturnType<typeof useQuickCaptureDraft>["mode"],
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (mode === "task") return t("composer.bodyTaskPlaceholder");
  if (mode === "inbox") return t("desktop.contentPlaceholder");
  return t("dialogs.thoughtPlaceholder");
}

function QuickCaptureBodyField({ showTitle }: { readonly showTitle: boolean }): React.ReactElement {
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
                autoFocus={!showTitle}
                className={cn(
                  draft.isDraggingFiles && "border-primary",
                  draft.expanded && "min-h-0 flex-1",
                )}
                minRows={draft.expanded ? 12 : draft.mode === "daily" ? 3 : 4}
                onChange={(md) => field.onChange(md)}
                onFetchUrlTitle={actions.handleComposerFetchUrlTitle}
                onIngestUrl={actions.handleComposerIngestUrl}
                onSubmit={() => void actions.handleCreateIntent("create")}
                onUploadFile={actions.handleComposerUploadFile}
                placeholder={resolveBodyPlaceholder(draft.mode, t)}
                preset="composer"
                ref={actions.composerRef}
                spaces={draft.activeSpaces}
                surfaceClassName={cn(
                  "transition-[min-height] duration-[var(--duration-slow)] ease-[var(--ease-emphasized)] motion-reduce:transition-none",
                  draft.expanded && "min-h-[320px] flex-1",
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

function resolveQuickCaptureTagColor(tag: string, workspaceTags: readonly WorkspaceTagEntry[]): SemanticHue | undefined {
  const key = stripTagPrefix(tag).trim().toLowerCase();
  const found = workspaceTags.find((entry) => entry.tagKey.toLowerCase() === key);
  return found && isSemanticHue(found.color) ? found.color : undefined;
}

function QuickCaptureOptionalFields({
  tagsFieldVisible, urlFieldVisible, tagOptions, workspaceTags,
}: {
  readonly tagsFieldVisible: boolean; readonly urlFieldVisible: boolean;
  readonly tagOptions: readonly string[]; readonly workspaceTags: readonly WorkspaceTagEntry[];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const selectedTags = parseCaptureTags(draft.tagsText);

  return (
    <>
      <QuickCaptureDisclosure open={tagsFieldVisible}>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {selectedTags.map((tag) => (
              <span className="group/tag inline-flex items-center gap-0.5" key={tag}>
                <TagPill color={resolveQuickCaptureTagColor(tag, workspaceTags)} size="sm" tag={tag} />
                <Button
                  aria-label={t("document.removeTagAria", { tag })}
                  className="size-4 rounded-full"
                  onClick={() => draft.form.setValue("tagsText", removeTagText(draft.tagsText, tag), { shouldDirty: true })}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <CloseIcon />
                </Button>
              </span>
            ))}
            <TagsPickerChip tagOptions={tagOptions} />
          </div>
          <FormField
            control={draft.form.control}
            name="tagsText"
            render={({ field }) => (
              <FormItem className="w-full gap-1">
                <FormControl>
                  <Input {...field} aria-label={t("dialogs.tagsOptionalLabel")} className="w-full" placeholder={t("dialogs.quickCaptureTagsPlaceholder")} size="sm" startAddon={<HashtagIcon />} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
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
            {draft.mode !== "inbox" ? (
              <EntityPickerPopover<SpaceId>
                align="end"
                onChange={(val) => actions.setIngestSpaceId(val)}
                options={draft.activeSpaces.map((s) => ({
                  value: s.id, label: s.name, icon: <SpaceIcon color={s.color} icon={s.icon} size="xs" />,
                }))}
                side="top"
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
  if (draft.mode === "daily") {
    label = t("composer.destinationDaily", { date: draft.targetDailyDate });
  } else if (draft.mode === "inbox") {
    label = t("composer.destinationInbox", { space: inboxSpaceName });
  } else if (draft.mode === "task") {
    label = projectName
      ? t("composer.destinationTaskProject", { space: spaceName, project: projectName })
      : t("composer.destinationTask", { space: spaceName });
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
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [workspaceTags, setWorkspaceTags] = useState<readonly WorkspaceTagEntry[]>(EMPTY_WORKSPACE_TAGS);
  const handleLoadedTags = useCallback((next: readonly WorkspaceTagEntry[]) => setWorkspaceTags(next), []);
  const sdkCtx = useOptionalInkadeSdkContext();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const urlFieldVisible = draft.showUrlField || Boolean(draft.sourceUrl.trim());
  const tagsFieldVisible = draft.showTagsField || Boolean(draft.tagsText.trim());
  const selectedSpaceId = (draft.spaceId || draft.defaultWritableSpaceId) as SpaceId;
  const voiceTargetSpaceId =
    (draft.mode === "note" || draft.mode === "task") && draft.spaceId
      ? asSpaceId(draft.spaceId)
      : draft.defaultInboxSpaceId;
  const showTitle = draft.mode === "note" || draft.mode === "task";
  const tagOptions = useMemo(() => {
    if (workspaceTags.length > 0) {
      return [...workspaceTags]
        .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.tagKey.localeCompare(b.tagKey)))
        .slice(0, 24)
        .map((entry) => entry.displayName || entry.tagKey);
    }
    return aggregateTagCounts(draft.composerDocs).slice(0, 24).map((item) => item.tag);
  }, [draft.composerDocs, workspaceTags]);

  return (
    <>
      {sdkCtx?.client ? <QuickCaptureTagRegistryReader onTags={handleLoadedTags} /> : null}
      <QuickCaptureDestinationSummary selectedSpaceId={selectedSpaceId} />
      <QuickCaptureTitleField showTitle={showTitle} />
      <QuickCaptureBodyField showTitle={showTitle} />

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
        onToggleVoice={() => setVoiceOpen((prev) => !prev)}
        selectedSpaceId={selectedSpaceId}
        tagsFieldVisible={tagsFieldVisible}
        urlFieldVisible={urlFieldVisible}
        voiceOpen={voiceOpen}
      />

      <QuickCaptureDisclosure open={voiceOpen}>
        <VoiceCaptureBar
          onClose={() => setVoiceOpen(false)}
          onTranscribed={(res) => {
            if (res.document && draft.mode !== "daily") onNavigateDoc(res.document.id);
            else if (res.text) {
              const prev = draft.form.getValues("text");
              draft.form.setValue("text", prev ? `${prev}\n\n${res.text}` : res.text, { shouldDirty: true });
            }
          }}
          spaceId={voiceTargetSpaceId}
          target={draft.mode === "daily" ? "daily" : "clip"}
          userNotesMarkdown={draft.text}
        />
      </QuickCaptureDisclosure>

      <QuickCaptureOptionalFields
        tagOptions={tagOptions}
        tagsFieldVisible={tagsFieldVisible}
        urlFieldVisible={urlFieldVisible}
        workspaceTags={workspaceTags}
      />
      <QuickCaptureUrlBanner onNavigateDoc={onNavigateDoc} />
    </>
  );
}
