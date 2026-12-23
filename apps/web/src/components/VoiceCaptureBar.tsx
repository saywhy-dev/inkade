import {
  AUDIO_LANGUAGE_HINTS,
  AUDIO_TRANSCRIBE_TARGETS,
  formatClockSeconds,
  todayLocalDateString,
  type AudioLanguageHint,
  type AudioTranscribeMode,
  type AudioTranscribeResult,
  type AudioTranscribeTarget,
  type DocumentId,
  type DocumentKind,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { invalidateQueryKey } from "../lib/query-invalidation.ts";
import { inkadeInvalidations, inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { Button, cn, StatusDot } from "@inkade/ui";
import {
  CheckCircleIcon,
  CloseIcon,
  MicrophoneAltIcon,
  PaperclipIcon,
  StopIcon,
} from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useRef, useState } from "react";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { useVoiceRecorder } from "../lib/useVoiceRecorder.ts";

export interface VoiceTranscribeCallbackMeta {
  readonly target: AudioTranscribeTarget;
  readonly userNotesMarkdown?: string | undefined;
}

export interface VoiceCaptureBarProps {
  readonly target?: AudioTranscribeTarget | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly targetDocumentId?: DocumentId | undefined;
  readonly dailyDate?: string | undefined;
  readonly title?: string | undefined;
  readonly userNotesMarkdown?: string | undefined;
  readonly onTranscribed?:
    | ((result: AudioTranscribeResult, meta?: VoiceTranscribeCallbackMeta) => void)
    | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export interface StandaloneVoiceCaptureBarProps extends VoiceCaptureBarProps {
  readonly client: InkadeClient;
  readonly onInvalidateDocuments?:
    | ((docId?: DocumentId, kind?: DocumentKind) => void)
    | undefined;
  readonly onInvalidateDaily?: ((today: string) => void) | undefined;
}

const VOICE_LANG_LABEL_KEYS: Readonly<Record<AudioLanguageHint, string>> = {
  auto: "voice.langAuto",
  zh: "voice.langZh",
  en: "voice.langEn",
  "zh-en": "voice.langZhEn",
};

function VoiceRecordingTrailingActions({
  isActive, submitting, onStopAndSave, onCancel, onClose,
}: {
  readonly isActive: boolean;
  readonly submitting: boolean;
  readonly onStopAndSave: () => void;
  readonly onCancel: () => void;
  readonly onClose?: (() => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (isActive) {
    return (
      <>
        <Button data-testid="voice-stop-save-btn" loading={submitting} onClick={onStopAndSave} size="xs" type="button" variant="default">
          <StopIcon className="size-3" /><span>{t("voice.stopAndSaveBtn")}</span>
        </Button>
        <Button onClick={onCancel} size="xs" type="button" variant="ghost">{t("common.cancel")}</Button>
      </>
    );
  }
  if (!onClose) return null;
  return (
    <Button aria-label={t("common.close")} onClick={onClose} size="icon-xs" type="button" variant="ghost">
      <CloseIcon />
    </Button>
  );
}

function VoiceRecorderStatusControl({
  recorder, submitting,
}: {
  readonly recorder: ReturnType<typeof useVoiceRecorder>;
  readonly submitting: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex items-center gap-2">
      {recorder.status === "recording" || recorder.status === "paused" ? (
        <>
          <StatusDot
            pulse={recorder.status === "recording"}
            size="sm"
            tone={recorder.status === "recording" ? "danger" : "warning"}
          />
          <span className="font-mono font-semibold text-foreground tabular-nums">{formatClockSeconds(recorder.elapsedSec)}</span>
          <div aria-hidden="true" className="flex h-4 items-end gap-0.5">
            {[0.35, 0.7, 1, 0.65, 0.4].map((weight, idx) => (
              <span className="w-1 rounded-full bg-primary/80 transition-[height]" key={idx} style={{ height: `${Math.max(20, Math.round(recorder.audioLevel * weight * 100))}%` }} />
            ))}
          </div>
        </>
      ) : (
        <Button data-testid="voice-start-recording-btn" disabled={submitting || recorder.starting} loading={recorder.starting} onClick={() => void recorder.startRecording()} size="xs" type="button" variant="default">
          <MicrophoneAltIcon className="size-3.5" /><span>{t("voice.startRecordingBtn")}</span>
        </Button>
      )}
      {(recorder.status === "denied" || recorder.status === "unsupported") && (
        <span className="text-[11px] text-warning-text">
          {recorder.status === "denied" ? t("voice.micDeniedFallback") : t("voice.micUnsupportedFallback")}
        </span>
      )}
    </div>
  );
}

function VoiceSuggestedActionsList({
  suggestedItems, addedItems, addingItems, onAddTodo,
}: {
  readonly suggestedItems: readonly string[];
  readonly addedItems: ReadonlySet<string>;
  readonly addingItems: ReadonlySet<string>;
  readonly onAddTodo: (text: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2" data-testid="voice-suggested-actions">
      <span className="text-[11px] font-medium text-muted-foreground">{t("voice.suggestedActionsHeading")}</span>
      <div className="flex flex-wrap gap-1.5">
        {suggestedItems.map((item) => {
          const added = addedItems.has(item);
          const adding = addingItems.has(item);
          return (
            <Button
              className={cn(
                "h-[var(--inkade-pill-h-chip)] max-w-full rounded-full px-2 text-[length:var(--inkade-pill-text)]",
                added && "border-success-border bg-success-subtle text-success-text",
              )}
              disabled={added || adding}
              key={item}
              loading={adding}
              onClick={() => onAddTodo(item)}
              size="xs"
              type="button"
              variant="outline"
            >
              <CheckCircleIcon className="size-3 shrink-0" />
              <span className="truncate">{item}</span>
              {added && (
                <span className="shrink-0 text-[length:var(--inkade-pill-text)] opacity-85">
                  {`· ${t("voice.actionAddedBadge")}`}
                </span>
              )}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

export function StandaloneVoiceCaptureBar({
  client, onInvalidateDocuments, onInvalidateDaily, target = "clip", spaceId,
  targetDocumentId, dailyDate, title, userNotesMarkdown, onTranscribed, onClose, className,
}: StandaloneVoiceCaptureBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const recorder = useVoiceRecorder("auto");
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);
  const addingTodoRef = useRef(new Set<string>());
  const [submitting, setSubmitting] = useState(false);
  const [mergeWithNotes, setMergeWithNotes] = useState(Boolean(userNotesMarkdown?.trim()));
  const [suggestedItems, setSuggestedItems] = useState<readonly string[]>([]);
  const [addedItems, setAddedItems] = useState<ReadonlySet<string>>(() => new Set());
  const [addingItems, setAddingItems] = useState<ReadonlySet<string>>(() => new Set());

  const submitBlob = useCallback(async (blob: Blob, filename = `voice-${Date.now()}.webm`) => {
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const mode: AudioTranscribeMode = mergeWithNotes ? "merge_notes" : "raw_only";
      const submittedNotes =
        mergeWithNotes && userNotesMarkdown?.trim() ? userNotesMarkdown.trim() : undefined;
      const effectiveTarget: AudioTranscribeTarget = targetDocumentId
        ? AUDIO_TRANSCRIBE_TARGETS.byKey.Document
        : target;
      const result = await client.ingestAudio.transcribe({
        file: blob, filename, languageHint: recorder.languageHint, mode,
        ...(submittedNotes ? { userNotesMarkdown: submittedNotes } : {}),
        ...(title?.trim() ? { title: title.trim() } : {}),
        ...(spaceId ? { spaceId } : {}),
        ...(targetDocumentId
          ? { targetDocumentId, target: AUDIO_TRANSCRIBE_TARGETS.byKey.Document }
          : { target, ...(dailyDate ? { dailyDate } : {}) }),
      });
      if (target !== AUDIO_TRANSCRIBE_TARGETS.byKey.Transcript || result.document) {
        onInvalidateDocuments?.(result.document?.id, result.document?.kind);
      }
      if (target === AUDIO_TRANSCRIBE_TARGETS.byKey.Daily && !targetDocumentId) {
        onInvalidateDaily?.(dailyDate ?? todayLocalDateString());
      }
      if (result.suggestedActionItems && result.suggestedActionItems.length > 0) setSuggestedItems(result.suggestedActionItems);
      inkadeNotifier.success(t("voice.transcribeSuccessToast"));
      onTranscribed?.(result, { target: effectiveTarget, userNotesMarkdown: submittedNotes });
    } catch (err) {
      inkadeNotifier.error(t("voice.transcribeFailedToast"), err);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [client.ingestAudio, dailyDate, mergeWithNotes, onInvalidateDaily, onInvalidateDocuments, onTranscribed, recorder.languageHint, spaceId, t, target, targetDocumentId, title, userNotesMarkdown]);

  const handleStopAndSave = async () => {
    if (submitting || submittingRef.current) return;
    submittingRef.current = true;
    try {
      const blob = await recorder.stopRecording();
      if (blob) await submitBlob(blob);
    } catch (err) {
      inkadeNotifier.error(t("voice.transcribeFailedToast"), err);
    } finally {
      submittingRef.current = false;
    }
  };

  const handleAddSuggestedTodo = async (text: string) => {
    if (addedItems.has(text) || addingTodoRef.current.has(text)) return;
    addingTodoRef.current.add(text);
    setAddingItems((prev) => new Set([...prev, text]));
    try {
      const targetDate = dailyDate ?? todayLocalDateString();
      const daily = await client.documents.getDaily(targetDate);
      await client.outlineNodes.create({ documentId: daily.document.id, parentNodeId: null, contentMarkdown: text, checked: false });
      onInvalidateDaily?.(targetDate);
      setAddedItems((prev) => new Set([...prev, text]));
      inkadeNotifier.success(t("voice.addedActionItemToast"));
    } catch (err) {
      inkadeNotifier.error(t("document.voiceAddTodoFailedToast"), err);
    } finally {
      addingTodoRef.current.delete(text);
      setAddingItems((prev) => {
        const next = new Set(prev);
        next.delete(text);
        return next;
      });
    }
  };

  const cycleLanguage = () => {
    const idx = AUDIO_LANGUAGE_HINTS.values.indexOf(recorder.languageHint);
    recorder.setLanguageHint(AUDIO_LANGUAGE_HINTS.values[(idx + 1) % AUDIO_LANGUAGE_HINTS.values.length] ?? "auto");
  };

  const onRecoverClick = () => {
    void recorder.consumeRecoverableBlob().then((b) => (b ? submitBlob(b) : undefined)).catch((err) => inkadeNotifier.error(t("voice.transcribeFailedToast"), err));
  };

  return (
    <div className={cn("flex flex-col gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs", className)} data-testid="voice-capture-bar">
      <input accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void submitBlob(file, file.name); }} ref={uploadInputRef} type="file" />
      {recorder.recoverableBlob && recorder.status === "idle" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning-border bg-warning-subtle px-2.5 py-1.5 text-[11px] text-warning-text" data-testid="voice-recovery-banner">
          <span>{t("voice.recoveryBannerText")}</span>
          <div className="flex items-center gap-1">
            <Button disabled={submitting} onClick={onRecoverClick} size="xs" type="button" variant="default">{t("voice.recoverSubmitBtn")}</Button>
            <Button onClick={() => void recorder.discardRecovery()} size="xs" type="button" variant="ghost">{t("voice.discardRecoveryBtn")}</Button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <VoiceRecorderStatusControl recorder={recorder} submitting={submitting} />
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            aria-label={t("voice.languageHintTooltip")}
            className="text-[length:var(--inkade-pill-text)]"
            data-testid="voice-language-toggle"
            onClick={cycleLanguage}
            size="xs"
            title={t("voice.languageHintTooltip")}
            type="button"
            variant="outline"
          >
            {t(VOICE_LANG_LABEL_KEYS[recorder.languageHint] as "voice.langAuto")}
          </Button>
          <Button
            aria-pressed={mergeWithNotes}
            className={cn(
              "text-[length:var(--inkade-pill-text)]",
              mergeWithNotes && "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
            )}
            data-testid="voice-merge-mode-toggle"
            onClick={() => setMergeWithNotes((prev) => !prev)}
            size="xs"
            type="button"
            variant="outline"
          >
            {t("voice.mergeNotesModeLabel")}
          </Button>
          <Button disabled={submitting} onClick={() => uploadInputRef.current?.click()} size="xs" title={t("voice.uploadAudioFallbackBtn")} type="button" variant="ghost">
            <PaperclipIcon className="size-3" /><span className="hidden sm:inline">{t("voice.uploadAudioFallbackBtn")}</span>
          </Button>
          <VoiceRecordingTrailingActions isActive={recorder.status === "recording" || recorder.status === "paused"} onCancel={recorder.cancelRecording} onClose={onClose} onStopAndSave={() => void handleStopAndSave()} submitting={submitting} />
        </div>
      </div>
      {suggestedItems.length > 0 && <VoiceSuggestedActionsList addedItems={addedItems} addingItems={addingItems} onAddTodo={(item) => void handleAddSuggestedTodo(item)} suggestedItems={suggestedItems} />}
    </div>
  );
}

export function VoiceCaptureBar(props: VoiceCaptureBarProps): React.ReactElement {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const onInvalidateDocuments = useCallback((docId?: DocumentId, kind?: DocumentKind) => {
    void Promise.all(
      inkadeInvalidations.documentChanged(queryClient, {
        ...(docId ? { documentId: docId } : {}),
        ...(kind ? { kind } : {}),
      }),
    );
  }, [queryClient]);
  const onInvalidateDaily = useCallback((today: string) => {
    void invalidateQueryKey(queryClient, inkadeQueryKeys.dailyOutline(today));
  }, [queryClient]);
  return <StandaloneVoiceCaptureBar {...props} client={client} onInvalidateDaily={onInvalidateDaily} onInvalidateDocuments={onInvalidateDocuments} />;
}
