import { asSpaceId, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import {
  Badge,
  Button,
  Checkbox,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SpaceIcon,
  Spinner,
  Switch,
} from "@inkade/ui";
import { ArrowRightIcon } from "@solar-icons/react/linear/arrow-right";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { GalleryAddIcon } from "@solar-icons/react/linear/gallery-add";
import { GlobeIcon } from "@solar-icons/react/linear/globe";
import { HashtagIcon } from "@solar-icons/react/linear/hashtag";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { Microphone3Icon } from "@solar-icons/react/linear/microphone-3";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import { useState } from "react";
import type { useQuickCaptureIngest } from "./useQuickCaptureIngest.ts";
import { VoiceCaptureBar } from "./VoiceCaptureBar.tsx";

export function QuickCaptureUrlBanner({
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
    <div className="flex flex-col gap-2.5 rounded-lg border border-primary/25 bg-brand-subtle/35 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <GlobeIcon className="size-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
          <span className="font-medium text-foreground">{t("dialogs.detectedUrlLabel")}</span>
          {ingest.detectedDomain && <Badge size="sm" variant="outline">{ingest.detectedDomain}</Badge>}
          <span className="max-w-64 truncate font-mono text-[11px] text-muted-foreground">{ingest.detectedUrl}</span>
        </div>

        <div className="flex items-center gap-2">
          <Select<SpaceId>
            onValueChange={(val) => ingest.setIngestSpaceId(val ? asSpaceId(val) : ingest.defaultInboxSpaceId)}
            value={ingest.ingestSpaceId || ingest.defaultInboxSpaceId}
          >
            <SelectTrigger aria-label={t("dialogs.ingestTargetSpaceLabel")} size="sm">
              <SelectValue>
                {selectedIngestSpace ? (
                  <span className="inline-flex items-center gap-1.5">
                    <SpaceIcon color={selectedIngestSpace.color} icon={selectedIngestSpace.icon} size="xs" /><span>{selectedIngestSpace.name}</span>
                  </span>
                ) : t("dialogs.ingestTargetSpaceLabel")}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {ingest.activeSpaces.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  <span className="inline-flex items-center gap-1.5"><SpaceIcon color={s.color} icon={s.icon} size="xs" /><span>{s.name}</span></span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>

          <Button disabled={ingest.ingestUrlPending} loading={ingest.ingestUrlPending} onClick={() => ingest.detectedUrl && ingest.onIngestUrl(ingest.detectedUrl)} size="sm" type="button">
            <SparklesIcon />{ingest.ingestUrlPending ? t("dialogs.ingestingUrlBtn") : t("dialogs.ingestUrlBtn")}
          </Button>
        </div>
      </div>

      {ingest.ingestedResult && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-primary/15 pt-2.5 text-xs">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success-text" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold text-foreground">{ingest.ingestedResult.document.title}</p>
              {ingest.ingestedResult.document.excerpt && <p className="mt-0.5 line-clamp-2 text-muted-foreground">{ingest.ingestedResult.document.excerpt}</p>}
              <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                {t("dialogs.ingestSuccessMeta", {
                  images: ingest.ingestedResult.mirroredImages,
                  space: ingest.activeSpaces.find((s) => s.id === ingest.ingestedResult?.document.spaceId)?.name ?? ingest.ingestedResult.document.spaceId,
                })}
              </p>
            </div>
          </div>
          <Button onClick={() => onNavigateDoc(ingest.ingestedResult!.document.id)} size="xs" type="button" variant="outline">
            {t("dialogs.openIngestedDoc")}<ArrowRightIcon />
          </Button>
        </div>
      )}
    </div>
  );
}

function QuickCaptureThoughtField({
  ingest,
  urlFieldVisible,
  tagsFieldVisible,
  onNavigateDoc,
}: {
  readonly ingest: ReturnType<typeof useQuickCaptureIngest>;
  readonly urlFieldVisible: boolean;
  readonly tagsFieldVisible: boolean;
  readonly onNavigateDoc: (docId: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [voiceOpen, setVoiceOpen] = useState(false);
  const voiceTargetSpaceId =
    ingest.watchedTarget === "space" && ingest.watchedSpaceId
      ? asSpaceId(ingest.watchedSpaceId)
      : ingest.defaultInboxSpaceId;
  return (
    <FormField
      control={ingest.form.control}
      name="text"
      render={({ field }) => (
        <FormItem className="w-full">
          <div className="flex w-full items-center justify-between gap-2">
            <FormLabel>{t("dialogs.thoughtLabel")}</FormLabel>
            {ingest.uploadingImage && <span className="inline-flex items-center gap-1.5 text-xs text-primary"><Spinner className="size-3" size="xs" /><span>{t("dialogs.uploadingImage")}</span></span>}
          </div>
          <div
            className={`w-full rounded-md transition-colors ${ingest.isDraggingImage ? "bg-primary/5" : ""}`}
            onDragLeave={() => ingest.setIsDraggingImage(false)}
            onDragOver={(e) => { e.preventDefault(); ingest.setIsDraggingImage(true); }}
            onDrop={ingest.handleDrop}
          >
            <FormControl>
              <RichMarkdownComposer
                ariaLabel={t("dialogs.thoughtLabel")}
                autoFocus
                className={ingest.isDraggingImage ? "border-primary" : undefined}
                minRows={4}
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
                workspaceDocs={ingest.composerDocs}
              />
            </FormControl>
          </div>
          <div className="flex w-full flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span className="hidden items-center gap-1.5 sm:inline-flex"><GalleryAddIcon className="size-3 shrink-0" /><span>{t("dialogs.imageDropHint")}</span></span>
            <div className="flex flex-wrap items-center gap-1">
              {ingest.watchedTarget === "daily" && (
                <Button onClick={() => ingest.setShowUrlField((prev) => !prev)} size="xs" type="button" variant={urlFieldVisible ? "secondary" : "ghost"}>
                  <LinkMinimalistic2Icon className="size-3" /><span>{t("dialogs.addLinkToggle")}</span>
                </Button>
              )}
              <Button onClick={() => ingest.setShowTagsField((prev) => !prev)} size="xs" type="button" variant={tagsFieldVisible ? "secondary" : "ghost"}>
                <HashtagIcon className="size-3" /><span>{t("dialogs.addTagsToggle")}</span>
              </Button>
              <Button
                aria-expanded={voiceOpen}
                data-testid="quick-capture-voice-toggle"
                onClick={() => setVoiceOpen((prev) => !prev)}
                size="xs"
                type="button"
                variant={voiceOpen ? "secondary" : "ghost"}
              >
                <Microphone3Icon className="size-3" /><span>{t("voice.quickCaptureVoiceBtn")}</span>
              </Button>
            </div>
          </div>
          {voiceOpen && (
            <VoiceCaptureBar
              className="mt-1.5"
              onClose={() => setVoiceOpen(false)}
              onTranscribed={(res) => {
                if (res.document && ingest.watchedTarget !== "daily") {
                  onNavigateDoc(res.document.id);
                } else if (res.text) {
                  field.onChange(field.value ? `${field.value}\n\n${res.text}` : res.text);
                }
              }}
              spaceId={voiceTargetSpaceId}
              target={ingest.watchedTarget === "daily" ? "daily" : "clip"}
              userNotesMarkdown={field.value}
            />
          )}
          <FormMessage />
        </FormItem>
      )}
    />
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
  const { form } = ingest;
  const urlFieldVisible = ingest.watchedTarget !== "daily" || ingest.showUrlField || Boolean(ingest.watchedSourceUrl.trim());
  const tagsFieldVisible = ingest.showTagsField || Boolean(ingest.watchedTagsText.trim());
  const selectedSpaceObj =
    ingest.activeSpaces.find((s) => s.id === (ingest.watchedSpaceId || ingest.defaultWritableSpaceId)) ?? null;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl className="min-w-0 flex-1" size="sm">
          <SegmentedControlItem className="flex-1" onClick={() => form.setValue("target", "daily")} pressed={ingest.watchedTarget === "daily"}>{t("dialogs.appendToDaily")}</SegmentedControlItem>
          <SegmentedControlItem className="flex-1" onClick={() => form.setValue("target", "inbox")} pressed={ingest.watchedTarget === "inbox"}>{t("dialogs.saveToInbox")}</SegmentedControlItem>
          <SegmentedControlItem className="flex-1" onClick={() => form.setValue("target", "space")} pressed={ingest.watchedTarget === "space"}>{t("dialogs.saveToSpace")}</SegmentedControlItem>
        </SegmentedControl>
        {ingest.watchedTarget === "space" && (
          <Select<string>
            onValueChange={(val) => {
              if (val) form.setValue("spaceId", val);
            }}
            value={ingest.watchedSpaceId || ingest.defaultWritableSpaceId}
          >
            <SelectTrigger aria-label={t("dialogs.ingestTargetSpaceLabel")} className="w-40" size="sm">
              <SelectValue>
                {selectedSpaceObj ? (
                  <span className="inline-flex items-center gap-1.5">
                    <SpaceIcon color={selectedSpaceObj.color} icon={selectedSpaceObj.icon} size="xs" />
                    <span className="truncate">{selectedSpaceObj.name}</span>
                  </span>
                ) : (
                  t("dialogs.ingestTargetSpaceLabel")
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {ingest.activeSpaces.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  <span className="inline-flex items-center gap-1.5">
                    <SpaceIcon color={s.color} icon={s.icon} size="xs" />
                    <span>{s.name}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
      </div>
      <QuickCaptureThoughtField ingest={ingest} onNavigateDoc={onNavigateDoc} tagsFieldVisible={tagsFieldVisible} urlFieldVisible={urlFieldVisible} />
      {(urlFieldVisible || tagsFieldVisible) && (
        <div className={`grid grid-cols-1 gap-3 ${urlFieldVisible && tagsFieldVisible ? "sm:grid-cols-2" : ""}`}>
          {urlFieldVisible && (
            <FormField control={form.control} name="sourceUrl" render={({ field }) => (
              <FormItem className="w-full"><FormLabel>{t("dialogs.sourceUrlOptional")}</FormLabel><FormControl><Input {...field} className="w-full" onChange={(e) => { field.onChange(e); ingest.setIngestedResult(null); }} placeholder="https://..." type="url" /></FormControl><FormMessage /></FormItem>
            )} />
          )}
          {tagsFieldVisible && (
            <FormField control={form.control} name="tagsText" render={({ field }) => (
              <FormItem className="w-full"><FormLabel>{t("dialogs.tagsOptionalLabel")}</FormLabel><FormControl><Input {...field} className="w-full" placeholder={t("dialogs.quickCaptureTagsPlaceholder")} /></FormControl><FormMessage /></FormItem>
            )} />
          )}
        </div>
      )}
      <QuickCaptureUrlBanner ingest={ingest} onNavigateDoc={onNavigateDoc} />
      <div className="flex flex-col divide-y divide-border/60 rounded-lg border border-border/70 bg-muted/35">
        {ingest.watchedTarget === "daily" && (
          <label className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-xs font-medium text-foreground">
            <Checkbox checked={ingest.watchedCaptureAsTodo || ingest.watchedMarkForAde} onCheckedChange={(checked) => form.setValue("captureAsTodo", Boolean(checked))} />
            <span>{t("dialogs.captureAsTodoLabel")}</span>
          </label>
        )}
        <label className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5">
          <div className="flex min-w-0 flex-col gap-0.5"><span className="text-xs font-medium text-foreground">{t("dialogs.markForAdeTitle")}</span><span className="text-[11px] text-muted-foreground">{t("dialogs.markForAdeDesc")}</span></div>
          <Switch checked={ingest.watchedMarkForAde} onCheckedChange={(checked) => form.setValue("markForAde", checked)} />
        </label>
      </div>
    </>
  );
}
