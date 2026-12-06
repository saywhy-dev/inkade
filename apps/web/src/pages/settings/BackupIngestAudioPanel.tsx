import type { AudioTranscribeResult, AudioTranscribeTarget } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  Button,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import { FileAudioIcon } from "@solar-icons/react/linear/file-audio";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useRef, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";

type SelectableAudioTarget = Exclude<AudioTranscribeTarget, "document">;
type AudioTargetLabelKey =
  | "ingestHub.audioTargetClip"
  | "ingestHub.audioTargetDaily"
  | "ingestHub.audioTargetDocument";

const AUDIO_TARGET_LABELS: Readonly<Record<AudioTranscribeTarget, AudioTargetLabelKey>> = {
  clip: "ingestHub.audioTargetClip",
  daily: "ingestHub.audioTargetDaily",
  document: "ingestHub.audioTargetDocument",
};

const SELECTABLE_AUDIO_TARGETS: readonly SelectableAudioTarget[] = ["clip", "daily"];

export function BackupIngestAudioPanel(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const audioFileRef = useRef<HTMLInputElement>(null);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioTarget, setAudioTarget] = useState<SelectableAudioTarget>("clip");
  const [audioLanguage, setAudioLanguage] = useState("");
  const [audioTitle, setAudioTitle] = useState("");
  const [audioResult, setAudioResult] = useState<AudioTranscribeResult | null>(null);

  const transcribeMutation = useMutation({
    mutationFn: (file: File) =>
      client.ingestAudio.transcribe({
        file,
        filename: file.name,
        target: audioTarget,
        ...(audioLanguage.trim() ? { language: audioLanguage.trim() } : {}),
        ...(audioTitle.trim() ? { title: audioTitle.trim() } : {}),
      }),
    onSuccess: async (res) => {
      setAudioResult(res);
      setAudioFile(null);
      await queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      inkadeNotifier.success(t("ingestHub.audioSuccessToast"));
    },
    onError: (err) => inkadeNotifier.error(t("ingestHub.audioFailedToast"), err),
  });

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">{t("ingestHub.audioDesc")}</p>

      <input
        accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg"
        className="hidden"
        onChange={(e) => setAudioFile(e.target.files?.[0] ?? null)}
        ref={audioFileRef}
        type="file"
      />
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border bg-muted/30 p-3">
        <Button onClick={() => audioFileRef.current?.click()} size="xs" type="button" variant="outline">
          <FileAudioIcon />
          <span>{t("ingestHub.audioFileLabel")}</span>
        </Button>
        <span className="text-xs text-muted-foreground">
          {audioFile ? audioFile.name : t("ingestHub.audioSelectHint")}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-foreground">{t("ingestHub.audioTargetLabel")}</label>
          <Select<SelectableAudioTarget>
            onValueChange={(val) => {
              if (val === "clip" || val === "daily") setAudioTarget(val);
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

        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-foreground">{t("ingestHub.audioLanguageLabel")}</label>
          <Input
            onChange={(e) => setAudioLanguage(e.target.value)}
            placeholder={t("ingestHub.audioLanguagePlaceholder")}
            size="sm"
            value={audioLanguage}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-foreground">{t("ingestHub.audioTitleLabel")}</label>
          <Input
            onChange={(e) => setAudioTitle(e.target.value)}
            placeholder={t("ingestHub.audioTitlePlaceholder")}
            size="sm"
            value={audioTitle}
          />
        </div>
      </div>

      <div className="flex justify-end">
        <Button
          disabled={transcribeMutation.isPending || !audioFile}
          loading={transcribeMutation.isPending}
          onClick={() => {
            if (audioFile) transcribeMutation.mutate(audioFile);
          }}
          size="sm"
          type="button"
        >
          <FileAudioIcon />
          <span>
            {transcribeMutation.isPending ? t("ingestHub.audioUploadingBtn") : t("ingestHub.audioUploadBtn")}
          </span>
        </Button>
      </div>

      {audioResult && (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-foreground">{t("ingestHub.audioResultPreview")}</span>
            {audioResult.document && (
              <Button
                onClick={() =>
                  void navigate({
                    to: "/docs/$docId",
                    params: { docId: audioResult.document!.id },
                  })
                }
                size="xs"
                type="button"
                variant="outline"
              >
                {t("dialogs.openIngestedDoc")}
              </Button>
            )}
          </div>
          <p className="whitespace-pre-wrap text-muted-foreground">{audioResult.text}</p>
        </div>
      )}
    </div>
  );
}
