import { asSpaceId, type SpaceId } from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
  Input,
  SpaceIcon,
  Spinner,
} from "@inkade/ui";
import {
  ArrowRightIcon,
  CheckCircleIcon,
  CheckSquareIcon,
  GlobeIcon,
  HashtagIcon,
  Link2Icon,
  MicrophoneAltIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { EntityPickerPopover } from "../features/shell/EntityPickerPopover.tsx";
import type { useQuickCaptureIngest } from "./useQuickCaptureIngest.ts";
import { VoiceCaptureBar } from "./VoiceCaptureBar.tsx";

function QuickCaptureUrlBanner({
  ingest,
  onNavigateDoc,
}: {
  readonly ingest: ReturnType<typeof useQuickCaptureIngest>;
  readonly onNavigateDoc: (docId: string) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!ingest.detectedUrl) return null;
  const selectedIngestSpace = ingest.activeSpaces.find((s) => s.id === ingest.ingestSpaceId) ?? null;

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-primary/25 bg-brand-subtle/35 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs">
          <GlobeIcon className="size-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
          <span className="font-medium text-foreground">{t("dialogs.detectedUrlLabel")}</span>
          {ingest.detectedDomain ? <Badge size="sm" variant="outline">{ingest.detectedDomain}</Badge> : null}
          <span className="max-w-52 truncate font-mono text-[11px] text-muted-foreground">{ingest.detectedUrl}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <EntityPickerPopover<SpaceId>
            onChange={(val) => ingest.setIngestSpaceId(val)}
            options={ingest.activeSpaces.map((s) => ({
              value: s.id,
              label: s.name,
              icon: <SpaceIcon color={s.color} icon={s.icon} size="xs" />,
            }))}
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
            value={ingest.ingestSpaceId || ingest.defaultInboxSpaceId}
          />
          <Button
            disabled={ingest.ingestUrlPending}
            loading={ingest.ingestUrlPending}
            onClick={() => ingest.detectedUrl && ingest.onIngestUrl(ingest.detectedUrl)}
            size="xs"
            type="button"
          >
            <SparklesIcon />
            {ingest.ingestUrlPending ? t("dialogs.ingestingUrlBtn") : t("dialogs.ingestUrlBtn")}
          </Button>
        </div>
      </div>
      {ingest.ingestedResult ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-primary/15 pt-2 text-xs">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success-text" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold text-foreground">{ingest.ingestedResult.document.title}</p>
              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                {t("dialogs.ingestSuccessMeta", {
                  images: ingest.ingestedResult.mirroredImages,
                  space:
                    ingest.activeSpaces.find((s) => s.id === ingest.ingestedResult?.document.spaceId)?.name ??
                    ingest.ingestedResult.document.spaceId,
                })}
              </p>
            </div>
          </div>
          <Button onClick={() => onNavigateDoc(ingest.ingestedResult!.document.id)} size="xs" type="button" variant="outline">
            {t("dialogs.openIngestedDoc")}
            <ArrowRightIcon />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function QuickCaptureChipBar({
  ingest,
  selectedSpaceId,
  tagsFieldVisible,
  urlFieldVisible,
  voiceOpen,
  onToggleVoice,
}: {
  readonly ingest: ReturnType<typeof useQuickCaptureIngest>;
  readonly selectedSpaceId: SpaceId;
  readonly tagsFieldVisible: boolean;
  readonly urlFieldVisible: boolean;
  readonly voiceOpen: boolean;
  readonly onToggleVoice: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const selectedSpaceObj = useMemo(
    () => ingest.activeSpaces.find((s) => s.id === selectedSpaceId) ?? null,
    [ingest.activeSpaces, selectedSpaceId],
  );

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {ingest.watchedTarget === "space" && ingest.activeSpaces.length > 0 ? (
        <EntityPickerPopover<SpaceId>
          onChange={(val) => ingest.form.setValue("spaceId", val)}
          options={ingest.activeSpaces.map((s) => ({
            value: s.id,
            label: s.name,
            icon: <SpaceIcon color={s.color} icon={s.icon} size="xs" />,
          }))}
          testId="quick-capture-space-picker"
          trigger={
            <Button aria-label={t("dialogs.ingestTargetSpaceLabel")} size="xs" type="button" variant="outline">
              {selectedSpaceObj ? (
                <>
                  <SpaceIcon color={selectedSpaceObj.color} icon={selectedSpaceObj.icon} size="xs" />
                  <span className="max-w-28 truncate">{selectedSpaceObj.name}</span>
                </>
              ) : (
                <span>{t("dialogs.ingestTargetSpaceLabel")}</span>
              )}
            </Button>
          }
          value={selectedSpaceId}
        />
      ) : null}

      {ingest.watchedTarget === "daily" ? (
        <Button
          aria-pressed={ingest.watchedCaptureAsTodo || ingest.watchedMarkForAde}
          onClick={() => ingest.form.setValue("captureAsTodo", !ingest.watchedCaptureAsTodo)}
          size="xs"
          type="button"
          variant={ingest.watchedCaptureAsTodo || ingest.watchedMarkForAde ? "secondary" : "outline"}
        >
          <CheckSquareIcon className="size-3" />
          <span>{t("dialogs.captureAsTodoLabel")}</span>
        </Button>
      ) : null}

      <Button
        aria-pressed={ingest.watchedMarkForAde}
        onClick={() => ingest.form.setValue("markForAde", !ingest.watchedMarkForAde)}
        size="xs"
        title={t("dialogs.markForAdeDesc")}
        type="button"
        variant={ingest.watchedMarkForAde ? "secondary" : "outline"}
      >
        <SparklesIcon className="size-3" />
        <span>{t("dialogs.markForAdeTitle")}</span>
      </Button>

      <Button aria-pressed={tagsFieldVisible} onClick={() => ingest.setShowTagsField((prev) => !prev)} size="xs" type="button" variant={tagsFieldVisible ? "secondary" : "ghost"}>
        <HashtagIcon className="size-3" />
        <span>{t("dialogs.addTagsToggle")}</span>
      </Button>

      <Button aria-pressed={urlFieldVisible} onClick={() => ingest.setShowUrlField((prev) => !prev)} size="xs" type="button" variant={urlFieldVisible ? "secondary" : "ghost"}>
        <Link2Icon className="size-3" />
        <span>{t("dialogs.addLinkToggle")}</span>
      </Button>

      <Button aria-expanded={voiceOpen} data-testid="quick-capture-voice-toggle" onClick={onToggleVoice} size="xs" type="button" variant={voiceOpen ? "secondary" : "ghost"}>
        <MicrophoneAltIcon className="size-3" />
        <span>{t("voice.quickCaptureVoiceBtn")}</span>
      </Button>
    </div>
  );
}

function QuickCaptureOptionalFields({
  ingest,
  tagsFieldVisible,
  urlFieldVisible,
}: {
  readonly ingest: ReturnType<typeof useQuickCaptureIngest>;
  readonly tagsFieldVisible: boolean;
  readonly urlFieldVisible: boolean;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!urlFieldVisible && !tagsFieldVisible) return null;
  return (
    <div className={`grid grid-cols-1 gap-2 ${urlFieldVisible && tagsFieldVisible ? "sm:grid-cols-2" : ""}`}>
      {tagsFieldVisible ? (
        <FormField
          control={ingest.form.control}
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
      ) : null}
      {urlFieldVisible ? (
        <FormField
          control={ingest.form.control}
          name="sourceUrl"
          render={({ field }) => (
            <FormItem className="w-full gap-1">
              <FormControl>
                <Input
                  {...field}
                  aria-label={t("dialogs.sourceUrlOptional")}
                  className="w-full"
                  onChange={(e) => {
                    field.onChange(e);
                    ingest.setIngestedResult(null);
                  }}
                  placeholder="https://..."
                  size="sm"
                  startAddon={<Link2Icon />}
                  type="url"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      ) : null}
    </div>
  );
}

export function QuickCaptureFormFields({
  ingest,
  onNavigateDoc,
}: {
  readonly ingest: ReturnType<typeof useQuickCaptureIngest>;
  readonly onNavigateDoc: (docId: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [voiceOpen, setVoiceOpen] = useState(false);
  const urlFieldVisible = ingest.showUrlField || Boolean(ingest.watchedSourceUrl.trim());
  const tagsFieldVisible = ingest.showTagsField || Boolean(ingest.watchedTagsText.trim());
  const selectedSpaceId = (ingest.watchedSpaceId || ingest.defaultWritableSpaceId) as SpaceId;
  const voiceTargetSpaceId =
    ingest.watchedTarget === "space" && ingest.watchedSpaceId
      ? asSpaceId(ingest.watchedSpaceId)
      : ingest.defaultInboxSpaceId;

  return (
    <>
      <FormField
        control={ingest.form.control}
        name="text"
        render={({ field }) => (
          <FormItem className="w-full gap-1.5">
            <div
              className={`w-full rounded-md transition-colors ${ingest.isDraggingImage ? "bg-primary/5" : ""}`}
              data-dropzone-owned="true"
              onDragLeave={() => ingest.setIsDraggingImage(false)}
              onDragOver={(e) => {
                e.preventDefault();
                ingest.setIsDraggingImage(true);
              }}
              onDrop={ingest.handleDrop}
            >
              <FormControl>
                <RichMarkdownComposer
                  ariaLabel={t("dialogs.thoughtLabel")}
                  autoFocus
                  className={ingest.isDraggingImage ? "border-primary" : undefined}
                  minRows={5}
                  onChange={(md) => field.onChange(md)}
                  onFetchUrlTitle={ingest.handleComposerFetchUrlTitle}
                  onIngestUrl={ingest.handleComposerIngestUrl}
                  onSubmit={() => void ingest.handleCaptureSubmit()}
                  onUploadFile={ingest.handleComposerUploadFile}
                  placeholder={t("dialogs.thoughtPlaceholder")}
                  preset="composer"
                  ref={ingest.composerRef}
                  spaces={ingest.activeSpaces}
                  templates={ingest.composerTemplates}
                  testId="quick-capture-composer"
                  value={field.value}
                  variant="borderless"
                  workspaceDocs={ingest.composerDocs}
                />
              </FormControl>
            </div>
            {ingest.uploadingImage ? (
              <span className="inline-flex items-center gap-1.5 text-xs text-primary">
                <Spinner className="size-3" size="xs" />
                <span>{t("dialogs.uploadingImage")}</span>
              </span>
            ) : null}
            <FormMessage />
          </FormItem>
        )}
      />

      <QuickCaptureChipBar
        ingest={ingest}
        onToggleVoice={() => setVoiceOpen((prev) => !prev)}
        selectedSpaceId={selectedSpaceId}
        tagsFieldVisible={tagsFieldVisible}
        urlFieldVisible={urlFieldVisible}
        voiceOpen={voiceOpen}
      />

      {voiceOpen ? (
        <VoiceCaptureBar
          onClose={() => setVoiceOpen(false)}
          onTranscribed={(res) => {
            if (res.document && ingest.watchedTarget !== "daily") onNavigateDoc(res.document.id);
            else if (res.text) {
              const prev = ingest.form.getValues("text");
              ingest.form.setValue("text", prev ? `${prev}\n\n${res.text}` : res.text, { shouldDirty: true });
            }
          }}
          spaceId={voiceTargetSpaceId}
          target={ingest.watchedTarget === "daily" ? "daily" : "clip"}
          userNotesMarkdown={ingest.watchedText}
        />
      ) : null}

      <QuickCaptureOptionalFields ingest={ingest} tagsFieldVisible={tagsFieldVisible} urlFieldVisible={urlFieldVisible} />
      <QuickCaptureUrlBanner ingest={ingest} onNavigateDoc={onNavigateDoc} />
    </>
  );
}
