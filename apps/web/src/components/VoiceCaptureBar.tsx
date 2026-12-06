import {
  AUDIO_LANGUAGE_HINTS,
  todayLocalDateString,
  type AudioLanguageHint,
  type AudioTranscribeMode,
  type AudioTranscribeResult,
  type AudioTranscribeTarget,
  type DocumentId,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { Badge, Button, cn } from "@inkade/ui";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { Microphone3Icon } from "@solar-icons/react/linear/microphone-3";
import { PaperclipIcon } from "@solar-icons/react/linear/paperclip";
import { StopIcon } from "@solar-icons/react/linear/stop";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useRef, useState } from "react";
import { useVoiceRecorder } from "../lib/useVoiceRecorder.ts";
import { showErrorToast, showSuccessToast } from "../lib/undo.ts";

export interface VoiceCaptureBarProps {
  readonly target?: AudioTranscribeTarget | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly targetDocumentId?: DocumentId | undefined;
  readonly title?: string | undefined;
  readonly userNotesMarkdown?: string | undefined;
  readonly onTranscribed?: ((result: AudioTranscribeResult) => void) | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export interface StandaloneVoiceCaptureBarProps extends VoiceCaptureBarProps {
  readonly client: InkadeClient;
  readonly onInvalidateDocuments?: ((docId?: DocumentId) => void) | undefined;
  readonly onInvalidateDaily?: ((today: string) => void) | undefined;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function StandaloneVoiceCaptureBar({
  client,
  onInvalidateDocuments,
  onInvalidateDaily,
  target = "clip",
  spaceId,
  targetDocumentId,
  title,
  userNotesMarkdown,
  onTranscribed,
  onClose,
  className,
}: StandaloneVoiceCaptureBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const recorder = useVoiceRecorder("auto");
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [mergeWithNotes, setMergeWithNotes] = useState(Boolean(userNotesMarkdown?.trim()));
  const [suggestedItems, setSuggestedItems] = useState<readonly string[]>([]);
  const [addedItems, setAddedItems] = useState<ReadonlySet<string>>(() => new Set());

  const submitBlob = useCallback(
    async (blob: Blob, filename = `voice-${Date.now()}.webm`) => {
      setSubmitting(true);
      try {
        const mode: AudioTranscribeMode =
          mergeWithNotes || Boolean(userNotesMarkdown?.trim()) ? "merge_notes" : "raw_only";
        const result = await client.ingestAudio.transcribe({
          file: blob,
          filename,
          languageHint: recorder.languageHint,
          mode,
          ...(userNotesMarkdown?.trim() ? { userNotesMarkdown: userNotesMarkdown.trim() } : {}),
          ...(title?.trim() ? { title: title.trim() } : {}),
          ...(spaceId ? { spaceId } : {}),
          ...(targetDocumentId ? { targetDocumentId, target: "document" } : { target }),
        });
        onInvalidateDocuments?.(result.document?.id);
        if (result.suggestedActionItems && result.suggestedActionItems.length > 0) {
          setSuggestedItems(result.suggestedActionItems);
        }
        showSuccessToast(t("voice.transcribeSuccessToast"));
        onTranscribed?.(result);
      } catch (err) {
        showErrorToast(t("voice.transcribeFailedToast"), err);
      } finally {
        setSubmitting(false);
      }
    },
    [
      client.ingestAudio,
      mergeWithNotes,
      onInvalidateDocuments,
      onTranscribed,
      recorder.languageHint,
      spaceId,
      t,
      target,
      targetDocumentId,
      title,
      userNotesMarkdown,
    ],
  );

  const handleStopAndSave = async () => {
    try {
      const blob = await recorder.stopRecording();
      if (blob) {
        await submitBlob(blob);
      }
    } catch (err) {
      showErrorToast(t("voice.transcribeFailedToast"), err);
    }
  };

  const handleAddSuggestedTodo = async (text: string) => {
    try {
      const today = todayLocalDateString();
      const daily = await client.documents.getDaily(today);
      await client.outlineNodes.create({
        documentId: daily.document.id,
        parentNodeId: null,
        contentMarkdown: text,
        checked: false,
      });
      onInvalidateDaily?.(today);
      setAddedItems((prev) => new Set([...prev, text]));
      showSuccessToast(t("voice.addedActionItemToast"));
    } catch (err) {
      showErrorToast(t("voice.transcribeFailedToast"), err);
    }
  };

  const cycleLanguage = () => {
    const idx = AUDIO_LANGUAGE_HINTS.indexOf(recorder.languageHint);
    const next: AudioLanguageHint =
      AUDIO_LANGUAGE_HINTS[(idx + 1) % AUDIO_LANGUAGE_HINTS.length] ?? "auto";
    recorder.setLanguageHint(next);
  };

  const langLabel =
    recorder.languageHint === "zh-en"
      ? t("voice.langZhEn")
      : recorder.languageHint === "zh"
        ? t("voice.langZh")
        : recorder.languageHint === "en"
          ? t("voice.langEn")
          : t("voice.langAuto");

  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs",
        className,
      )}
      data-testid="voice-capture-bar"
    >
      <input
        accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void submitBlob(file, file.name);
        }}
        ref={uploadInputRef}
        type="file"
      />

      {recorder.recoverableBlob && recorder.status === "idle" && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning-text"
          data-testid="voice-recovery-banner"
        >
          <span>{t("voice.recoveryBannerText")}</span>
          <div className="flex items-center gap-1">
            <Button
              disabled={submitting}
              onClick={() =>
                void recorder
                  .consumeRecoverableBlob()
                  .then((b) => (b ? submitBlob(b) : undefined))
                  .catch((err) => {
                    showErrorToast(t("voice.transcribeFailedToast"), err);
                  })
              }
              size="xs"
              type="button"
              variant="default"
            >
              {t("voice.recoverSubmitBtn")}
            </Button>
            <Button
              onClick={() => void recorder.discardRecovery()}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("voice.discardRecoveryBtn")}
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {recorder.status === "recording" || recorder.status === "paused" ? (
            <>
              <span
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  recorder.status === "recording" ? "animate-pulse bg-destructive" : "bg-warning",
                )}
              />
              <span className="font-mono font-semibold text-foreground tabular-nums">
                {formatDuration(recorder.elapsedSec)}
              </span>
              <div aria-hidden="true" className="flex h-4 items-end gap-0.5">
                {[0.35, 0.7, 1, 0.65, 0.4].map((weight, idx) => (
                  <span
                    className="w-1 rounded-full bg-primary/80 transition-[height]"
                    key={idx}
                    style={{
                      height: `${Math.max(20, Math.round(recorder.audioLevel * weight * 100))}%`,
                    }}
                  />
                ))}
              </div>
            </>
          ) : (
            <Button
              data-testid="voice-start-recording-btn"
              disabled={submitting}
              onClick={() => void recorder.startRecording()}
              size="xs"
              type="button"
              variant="default"
            >
              <Microphone3Icon className="size-3.5" />
              <span>{t("voice.startRecordingBtn")}</span>
            </Button>
          )}

          {(recorder.status === "denied" || recorder.status === "unsupported") && (
            <span className="text-[11px] text-warning-text">
              {recorder.status === "denied"
                ? t("voice.micDeniedFallback")
                : t("voice.micUnsupportedFallback")}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            className="cursor-pointer rounded-md border border-border/80 bg-background px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
            data-testid="voice-language-toggle"
            onClick={cycleLanguage}
            title={t("voice.languageHintTooltip")}
            type="button"
          >
            {langLabel}
          </button>

          <button
            className={cn(
              "cursor-pointer rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors",
              mergeWithNotes
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border/80 bg-background text-muted-foreground hover:text-foreground",
            )}
            data-testid="voice-merge-mode-toggle"
            onClick={() => setMergeWithNotes((prev) => !prev)}
            type="button"
          >
            {t("voice.mergeNotesModeLabel")}
          </button>

          <Button
            disabled={submitting}
            onClick={() => uploadInputRef.current?.click()}
            size="xs"
            title={t("voice.uploadAudioFallbackBtn")}
            type="button"
            variant="ghost"
          >
            <PaperclipIcon className="size-3" />
            <span className="hidden sm:inline">{t("voice.uploadAudioFallbackBtn")}</span>
          </Button>

          {recorder.status === "recording" || recorder.status === "paused" ? (
            <>
              <Button
                data-testid="voice-stop-save-btn"
                loading={submitting}
                onClick={() => void handleStopAndSave()}
                size="xs"
                type="button"
                variant="default"
              >
                <StopIcon className="size-3" />
                <span>{t("voice.stopAndSaveBtn")}</span>
              </Button>
              <Button
                onClick={recorder.cancelRecording}
                size="xs"
                type="button"
                variant="ghost"
              >
                {t("common.cancel")}
              </Button>
            </>
          ) : onClose ? (
            <Button
              aria-label={t("common.close")}
              onClick={onClose}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <CloseIcon className="size-3" />
            </Button>
          ) : null}
        </div>
      </div>

      {suggestedItems.length > 0 && (
        <div
          className="flex flex-col gap-1.5 border-t border-border/60 pt-2"
          data-testid="voice-suggested-actions"
        >
          <span className="text-[11px] font-medium text-muted-foreground">
            {t("voice.suggestedActionsHeading")}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {suggestedItems.map((item) => {
              const added = addedItems.has(item);
              return (
                <button
                  className={cn(
                    "inline-flex max-w-full cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                    added
                      ? "border-success/40 bg-success/10 text-success-text"
                      : "border-border bg-background text-foreground hover:bg-muted",
                  )}
                  disabled={added}
                  key={item}
                  onClick={() => void handleAddSuggestedTodo(item)}
                  type="button"
                >
                  <CheckCircleIcon className="size-3 shrink-0" />
                  <span className="truncate">{item}</span>
                  {added && <Badge size="sm" variant="secondary">{t("voice.actionAddedBadge")}</Badge>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function VoiceCaptureBar(props: VoiceCaptureBarProps): React.ReactElement {
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const onInvalidateDocuments = useCallback(
    (docId?: DocumentId) => {
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      if (docId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(docId) });
      }
    },
    [queryClient],
  );

  const onInvalidateDaily = useCallback(
    (today: string) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
    },
    [queryClient],
  );

  return (
    <StandaloneVoiceCaptureBar
      {...props}
      client={client}
      onInvalidateDaily={onInvalidateDaily}
      onInvalidateDocuments={onInvalidateDocuments}
    />
  );
}
