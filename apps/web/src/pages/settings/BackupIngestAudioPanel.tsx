import { asDocumentId, AUDIO_TRANSCRIBE_TARGETS, type AudioTranscribeResult } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeMutation, useSessionCapabilities } from "@inkade/client-runtime";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
} from "@inkade/ui";
import { FileAudioIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef, useState } from "react";
import { useAppNavigation } from "../../features/shell/navigation.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useHighlightedSettingId, useSettingsSearchRegistry } from "./settings-search-context.tsx";

const SELECTABLE_AUDIO_TARGETS = [
  AUDIO_TRANSCRIBE_TARGETS.byKey.Clip,
  AUDIO_TRANSCRIBE_TARGETS.byKey.Daily,
] as const;
type SelectableAudioTarget = (typeof SELECTABLE_AUDIO_TARGETS)[number];
type AudioTargetLabelKey = "ingestHub.audioTargetClip" | "ingestHub.audioTargetDaily";

const AUDIO_TARGET_LABELS: Readonly<Record<SelectableAudioTarget, AudioTargetLabelKey>> = {
  clip: "ingestHub.audioTargetClip",
  daily: "ingestHub.audioTargetDaily",
};

function AudioOptionsFields({
  audioTarget,
  audioLanguage,
  audioTitle,
  onTargetChange,
  onLanguageChange,
  onTitleChange,
}: {
  readonly audioTarget: SelectableAudioTarget;
  readonly audioLanguage: string;
  readonly audioTitle: string;
  readonly onTargetChange: (next: SelectableAudioTarget) => void;
  readonly onLanguageChange: (next: string) => void;
  readonly onTitleChange: (next: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <label className="text-xs font-medium text-foreground">{t("ingestHub.audioTargetLabel")}</label>
        <Select<SelectableAudioTarget>
          onValueChange={(val) => {
            if (val === AUDIO_TRANSCRIBE_TARGETS.byKey.Clip || val === AUDIO_TRANSCRIBE_TARGETS.byKey.Daily) onTargetChange(val);
          }}
          value={audioTarget}
        >
          <SelectTrigger size="sm">
            <SelectValue>{t(AUDIO_TARGET_LABELS[audioTarget])}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {SELECTABLE_AUDIO_TARGETS.map((target) => (
              <SelectItem key={target} value={target}>
                {t(AUDIO_TARGET_LABELS[target])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-foreground">{t("ingestHub.audioLanguageLabel")}</label>
          <Input
            onChange={(e) => onLanguageChange(e.target.value)}
            placeholder={t("ingestHub.audioLanguagePlaceholder")}
            size="sm"
            value={audioLanguage}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-foreground">{t("ingestHub.audioTitleLabel")}</label>
          <Input
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder={t("ingestHub.audioTitlePlaceholder")}
            size="sm"
            value={audioTitle}
          />
        </div>
      </div>
    </div>
  );
}

function AudioTranscribeDialog({
  open,
  onOpenChange,
  audioFile,
  onSelectFile,
  audioFileRef,
  audioTarget,
  audioLanguage,
  audioTitle,
  onTargetChange,
  onLanguageChange,
  onTitleChange,
  pending,
  onTranscribe,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly audioFile: File | null;
  readonly onSelectFile: (file: File | null) => void;
  readonly audioFileRef: React.RefObject<HTMLInputElement | null>;
  readonly audioTarget: SelectableAudioTarget;
  readonly audioLanguage: string;
  readonly audioTitle: string;
  readonly onTargetChange: (next: SelectableAudioTarget) => void;
  readonly onLanguageChange: (next: string) => void;
  readonly onTitleChange: (next: string) => void;
  readonly pending: boolean;
  readonly onTranscribe: (file: File) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("ingestHub.tabAudio")}</DialogTitle>
          <DialogDescription>{t("ingestHub.audioDesc")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          <input
            accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              e.target.value = "";
              onSelectFile(file);
            }}
            ref={audioFileRef}
            type="file"
          />
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-muted/30 p-3">
            <Button onClick={() => audioFileRef.current?.click()} size="xs" type="button" variant="outline">
              <FileAudioIcon />
              <span>{t("ingestHub.audioFileLabel")}</span>
            </Button>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {audioFile ? audioFile.name : t("ingestHub.audioSelectHint")}
            </span>
          </div>
          <AudioOptionsFields
            audioLanguage={audioLanguage}
            audioTarget={audioTarget}
            audioTitle={audioTitle}
            onLanguageChange={onLanguageChange}
            onTargetChange={onTargetChange}
            onTitleChange={onTitleChange}
          />
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="outline">
            {t("common.cancel")}
          </Button>
          <Button
            disabled={pending || !audioFile}
            loading={pending}
            onClick={() => {
              if (audioFile) onTranscribe(audioFile);
            }}
            size="sm"
            type="button"
          >
            <FileAudioIcon className="size-3.5" />
            <span>{pending ? t("ingestHub.audioUploadingBtn") : t("ingestHub.audioUploadBtn")}</span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function BackupIngestAudioPanel(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const capabilities = useSessionCapabilities();
  const canIngestAudio = !capabilities.isOperatorReadOnly;
  const navigation = useAppNavigation();
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const audioFileRef = useRef<HTMLInputElement>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioTarget, setAudioTarget] = useState<SelectableAudioTarget>("clip");
  const [audioLanguage, setAudioLanguage] = useState("");
  const [audioTitle, setAudioTitle] = useState("");
  const [audioResult, setAudioResult] = useState<AudioTranscribeResult | null>(null);

  const transcribeMutation = useInkadeMutation(
    {
      mutationFn: (client, file: File) =>
        client.ingestAudio.transcribe({
          file,
          filename: file.name,
          target: audioTarget,
          ...(audioLanguage.trim() ? { language: audioLanguage.trim() } : {}),
          ...(audioTitle.trim() ? { title: audioTitle.trim() } : {}),
        }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.documentChanged(queryClient),
    },
    {
      onSuccess: (res) => {
        setAudioResult(res);
        setAudioFile(null);
        setDialogOpen(false);
        inkadeNotifier.success(t("ingestHub.audioSuccessToast"));
      },
      onError: (err) => inkadeNotifier.error(t("ingestHub.audioFailedToast"), err),
    },
  );

  return (
    <div ref={(el) => registry?.registerSettingAnchor("integrations-audio", el)}>
      <SettingRow
        description={t("ingestHub.audioDesc")}
        highlighted={highlightedSettingId === "integrations-audio"}
        settingId="integrations-audio"
        title={
          <span className="inline-flex items-center gap-2">
            <FileAudioIcon className="size-4 text-muted-foreground" />
            <span>{t("ingestHub.tabAudio")}</span>
          </span>
        }
      >
        <Button
          disabled={!canIngestAudio}
          onClick={() => setDialogOpen(true)}
          size="sm"
          type="button"
          variant="outline"
        >
          <FileAudioIcon className="size-3.5" />
          <span>{t("ingestHub.audioUploadBtn")}</span>
        </Button>
      </SettingRow>

      {audioResult ? (
        <div className="mx-4 mb-3 flex flex-col gap-2 bg-muted/15 p-3 text-xs sm:mx-5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-foreground">{t("ingestHub.audioResultPreview")}</span>
            {audioResult.document ? (
              <Button
                onClick={() => {
                  const docId = audioResult.document?.id;
                  if (docId) navigation.openSidePeek(asDocumentId(docId));
                }}
                size="xs"
                type="button"
                variant="outline"
              >
                {t("dialogs.openIngestedDoc")}
              </Button>
            ) : null}
          </div>
          <p className="whitespace-pre-wrap text-muted-foreground">{audioResult.text}</p>
        </div>
      ) : null}

      <AudioTranscribeDialog
        audioFile={audioFile}
        audioFileRef={audioFileRef}
        audioLanguage={audioLanguage}
        audioTarget={audioTarget}
        audioTitle={audioTitle}
        onLanguageChange={setAudioLanguage}
        onOpenChange={setDialogOpen}
        onSelectFile={setAudioFile}
        onTargetChange={setAudioTarget}
        onTitleChange={setAudioTitle}
        onTranscribe={(file) => transcribeMutation.mutate(file)}
        open={dialogOpen}
        pending={transcribeMutation.isPending}
      />
    </div>
  );
}
