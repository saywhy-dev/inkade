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
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { FileAudioIcon } from "@solar-icons/react/linear/file-audio";
import type React from "react";
import { useRef, useState } from "react";
import { showErrorToast, showSuccessToast } from "../../lib/undo.ts";

export function BackupIngestAudioPanel(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const audioFileRef = useRef<HTMLInputElement>(null);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioTarget, setAudioTarget] = useState<AudioTranscribeTarget>("clip");
  const [audioLanguage, setAudioLanguage] = useState("");
  const [audioTitle, setAudioTitle] = useState("");
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioResult, setAudioResult] = useState<AudioTranscribeResult | null>(null);

  const handleTranscribeAudio = async (): Promise<void> => {
    if (!audioFile) return;
    setAudioBusy(true);
    try {
      const res = await client.ingestAudio.transcribe({
        file: audioFile,
        filename: audioFile.name,
        target: audioTarget,
        ...(audioLanguage.trim() ? { language: audioLanguage.trim() } : {}),
        ...(audioTitle.trim() ? { title: audioTitle.trim() } : {}),
      });
      setAudioResult(res);
      setAudioFile(null);
      await queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      showSuccessToast(t("ingestHub.audioSuccessToast"));
    } catch (err) {
      showErrorToast(t("ingestHub.audioFailedToast"), err);
    } finally {
      setAudioBusy(false);
    }
  };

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
        <Button
          onClick={() => audioFileRef.current?.click()}
          size="xs"
          type="button"
          variant="outline"
        >
          <FileAudioIcon />
          <span>{t("ingestHub.audioFileLabel")}</span>
        </Button>
        <span className="text-xs text-muted-foreground">
          {audioFile ? audioFile.name : t("ingestHub.audioSelectHint")}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-foreground">
            {t("ingestHub.audioTargetLabel")}
          </label>
          <Select<AudioTranscribeTarget>
            onValueChange={(val) => val && setAudioTarget(val)}
            value={audioTarget}
          >
            <SelectTrigger size="sm">
              <SelectValue>
                {audioTarget === "daily"
                  ? t("ingestHub.audioTargetDaily")
                  : audioTarget === "document"
                    ? t("ingestHub.audioTargetDocument")
                    : t("ingestHub.audioTargetClip")}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="clip">{t("ingestHub.audioTargetClip")}</SelectItem>
              <SelectItem value="daily">{t("ingestHub.audioTargetDaily")}</SelectItem>
            </SelectPopup>
          </Select>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-foreground">
            {t("ingestHub.audioLanguageLabel")}
          </label>
          <Input
            onChange={(e) => setAudioLanguage(e.target.value)}
            placeholder={t("ingestHub.audioLanguagePlaceholder")}
            size="sm"
            value={audioLanguage}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-foreground">
            {t("ingestHub.audioTitleLabel")}
          </label>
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
          disabled={audioBusy || !audioFile}
          loading={audioBusy}
          onClick={() => void handleTranscribeAudio()}
          size="sm"
          type="button"
        >
          <FileAudioIcon />
          <span>
            {audioBusy ? t("ingestHub.audioUploadingBtn") : t("ingestHub.audioUploadBtn")}
          </span>
        </Button>
      </div>

      {audioResult && (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-foreground">
              {t("ingestHub.audioResultPreview")}
            </span>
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
