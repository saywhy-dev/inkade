import { SUPPORTED_LOCALES, todayLocalDateString, type SpaceId, DOCUMENT_KINDS } from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { DEFAULT_QUICK_CAPTURE_SHORTCUT, toggleQuickCaptureWindow } from "@inkade/desktop/bridge";
import { detectPlatform } from "@tanstack/react-hotkeys";
import { setInkadeLocale, useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeMutation,
  useInkadeTags,
  useLocalFirstCreateDocument,
  useLocalFirstDailyAppend,
  useLocalFirstOutlineBatch,
  useOptionalSyncEngine,
  useSyncEngineState,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  cn,
  CopyButton,
  InlineCallout,
  Input,
  resolveUserFacingError,
  SegmentedControl,
  SegmentedControlItem,
  TagChipsInput,
  type TagChipsInputHandle,
  type TagSuggestionItem,
} from "@inkade/ui";
import { CalendarPlusIcon, CloseIcon, GlobeIcon, MicrophoneAltIcon, SendIcon, SparklesIcon, TranslateIcon, TuningIcon } from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { QuickCaptureConnectionPanel } from "./QuickCaptureConnectionPanel.tsx";
import type { OptionDescriptor } from "../components/shell/domain-labels.ts";
import { StandaloneVoiceCaptureBar } from "../components/VoiceCaptureBar.tsx";
import { isCaptureCurrentlyOffline, resolveExistingDailyDocumentId } from "../components/useQuickCaptureMutations.ts";
import {
  inferCaptureTitle,
  isCaptureHttpUrl,
  lookupCaptureUrlTitle,
  parseCaptureTags,
  prepareDailyCapture,
} from "../features/capture/quick-capture-core.ts";
import type { useQuickCapturePageSession } from "../features/capture/use-quick-capture-session.ts";
import { SpacePicker } from "../features/shell/pickers/SpacePicker.tsx";

export type QuickCaptureMode = "note" | "clip-url" | "daily";

interface ComposerState {
  readonly mode: QuickCaptureMode;
  readonly title: string;
  readonly content: string;
  readonly tagsCsv: string;
  readonly submitting: boolean;
  readonly voiceOpen: boolean;
  readonly status: {
    readonly kind: "success" | "error";
    readonly text: string;
    readonly technicalDetail?: string | undefined;
  } | null;
}

const MODE_ICON_BY_ID: Readonly<Record<QuickCaptureMode, React.ComponentType<{ readonly className?: string }>>> = {
  note: SparklesIcon,
  "clip-url": GlobeIcon,
  daily: CalendarPlusIcon,
};

function formatQuickCaptureShortcut(shortcut: string): string {
  const platform = detectPlatform();
  if (platform === "mac") {
    return shortcut
      .replaceAll("CommandOrControl+", "⌘")
      .replaceAll("Shift+", "⇧")
      .replaceAll("Alt+", "⌥");
  }
  return shortcut.replaceAll("CommandOrControl+", "Ctrl+");
}

export function QuickCapturePageHeader({
  onToggleSettings,
}: {
  readonly onToggleSettings: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale, setLocale } = useInkadeLocale();

  return (
    <header className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <span className="inline-flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <SparklesIcon className="size-3.5" />
        </span>
        <div>
          <div className="text-sm font-semibold leading-tight">{t("desktop.quickCaptureTitle")}</div>
          <div className="text-[11px] text-muted-foreground">
            {t("desktop.shortcutHint", { shortcut: formatQuickCaptureShortcut(DEFAULT_QUICK_CAPTURE_SHORTCUT) })}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <Button
          aria-label={t("desktop.languageToggle")}
          onClick={() => {
            const next = locale === SUPPORTED_LOCALES.byKey.ZhCn ? "en-US" : "zh-CN";
            setInkadeLocale(next);
            setLocale(next);
          }}
          size="icon-sm"
          title={t("desktop.languageToggle")}
          type="button"
          variant="outline"
        >
          <TranslateIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={t("desktop.configureConnection")}
          onClick={onToggleSettings}
          size="icon-sm"
          title={t("desktop.configureConnection")}
          type="button"
          variant="outline"
        >
          <TuningIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={t("desktop.closeWindow")}
          onClick={() => void toggleQuickCaptureWindow(false)}
          size="icon-sm"
          title={t("desktop.closeWindow")}
          type="button"
          variant="outline"
        >
          <CloseIcon />
        </Button>
      </div>
    </header>
  );
}

function useQuickCapturePageSubmit(
  session: ReturnType<typeof useQuickCapturePageSession>,
  composer: ComposerState,
  setComposer: React.Dispatch<React.SetStateAction<ComposerState>>,
  tagsInputRef: React.RefObject<TagChipsInputHandle | null>,
) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const syncState = useSyncEngineState();
  const localFirstCreateDoc = useLocalFirstCreateDocument();
  const localFirstDailyAppend = useLocalFirstDailyAppend();
  const localFirstOutlineBatch = useLocalFirstOutlineBatch();
  const isOffline = isCaptureCurrentlyOffline(syncState?.online);
  const hasConnectionCreds = session.hasConnectionCreds;

  const clipUrlMutation = useInkadeMutation({
    mutationFn: (
      sdkClient,
      vars: { readonly url: string; readonly spaceId?: SpaceId; readonly title?: string; readonly tags: readonly string[]; readonly mirrorImages?: boolean; readonly saveHtmlSnapshot?: boolean },
    ) => {
      if (isCaptureCurrentlyOffline(syncCtx?.engine?.getState().online)) {
        throw Object.assign(new Error("offline"), { code: "NETWORK_ERROR" });
      }
      return sdkClient.clips.ingestUrl({
        url: vars.url,
        ...(vars.spaceId ? { spaceId: vars.spaceId } : {}),
        ...(vars.title ? { title: vars.title } : {}),
        tags: [...vars.tags],
        ...(vars.mirrorImages !== undefined ? { mirrorImages: vars.mirrorImages } : {}),
        ...(vars.saveHtmlSnapshot !== undefined ? { saveHtmlSnapshot: vars.saveHtmlSnapshot } : {}),
      });
    },
    onSuccessInvalidate: ({ data, queryClient: qc }) =>
      inkadeInvalidations.documentChanged(qc, { documentId: data.document.id, kind: data.document.kind }),
  });

  const handleSubmit = useCallback(async (event?: React.FormEvent) => {
    event?.preventDefault();
    const rawContent = composer.content.trim();
    if (!rawContent || composer.submitting) return;
    if (!hasConnectionCreds) {
      session.setConnState((prev) => ({ ...prev, showSettings: true }));
      setComposer((prev) => ({ ...prev, status: { kind: "error", text: t("desktop.connectionNotSet") } }));
      return;
    }
    setComposer((prev) => ({ ...prev, submitting: true, status: null }));
    const flushedTags = tagsInputRef.current?.flushPending();
    const tags = flushedTags && flushedTags.length > 0 ? flushedTags : parseCaptureTags(composer.tagsCsv);
    try {
      let successText: string;
      if (composer.mode === "clip-url") {
        if (!isCaptureHttpUrl(rawContent)) {
          setComposer((prev) => ({
            ...prev,
            status: { kind: "error", text: t("desktop.invalidUrlHint") },
          }));
          return;
        }
        const res = await clipUrlMutation.mutateAsync({
          url: rawContent,
          ...(session.connState.spaceId ? { spaceId: session.connState.spaceId } : {}),
          ...(composer.title.trim() ? { title: composer.title.trim() } : {}),
          tags,
        });
        successText = t("desktop.captureSuccessDoc", { title: res.document.title });
      } else if (composer.mode === "daily") {
        const todayDate = todayLocalDateString();
        const prepared = prepareDailyCapture({ markdown: rawContent, tempIdPrefix: "qcp_" });
        if (prepared.isMultiLineStructured) {
          const dailyDocId = await resolveExistingDailyDocumentId({ todayDate, queryClient, syncCtx, client: session.client, isOffline });
          if (dailyDocId) {
            await localFirstOutlineBatch.mutateAsync({ documentId: dailyDocId, dailyDate: todayDate, operations: prepared.batchOperations });
          } else {
            await localFirstDailyAppend.mutateAsync({ date: todayDate, input: { contentMarkdown: rawContent } });
          }
        } else {
          await localFirstDailyAppend.mutateAsync({ date: todayDate, input: { contentMarkdown: rawContent } });
        }
        successText = isOffline ? t("desktop.offlineQueuedStatus") : t("desktop.captureSuccessDaily");
      } else {
        const targetSpaceId = session.connState.spaceId || session.spaces[0]?.id;
        if (!targetSpaceId) {
          setComposer((prev) => ({
            ...prev,
            status: { kind: "error", text: t("desktop.connectionNotSet") },
          }));
          return;
        }
        const res = await localFirstCreateDoc.mutateAsync({
          spaceId: targetSpaceId, kind: DOCUMENT_KINDS.byKey.Article,
          title: inferCaptureTitle(rawContent, composer.title, t("common.untitled"), 80),
          contentMarkdown: rawContent, tags,
        });
        successText = isOffline ? t("desktop.offlineQueuedStatus") : t("desktop.captureSuccessDoc", { title: res.document.title });
      }
      setComposer((prev) => ({ ...prev, title: "", content: "", tagsCsv: "", status: { kind: "success", text: successText } }));
    } catch (err) {
      const resolved = resolveUserFacingError(err, { isWriteOperation: true });
      setComposer((prev) => ({
        ...prev,
        status: {
          kind: "error",
          text: t("desktop.captureFailed", { error: resolved.description }),
          technicalDetail: resolved.technicalDetail,
        },
      }));
    } finally {
      setComposer((prev) => ({ ...prev, submitting: false }));
    }
  }, [clipUrlMutation, composer, hasConnectionCreds, isOffline, localFirstCreateDoc, localFirstDailyAppend, localFirstOutlineBatch, queryClient, session, setComposer, syncCtx, t, tagsInputRef]);

  return {
    clipUrlMutation,
    hasConnectionCreds,
    pendingOutboxCount: syncState?.pendingCount ?? 0,
    handleSubmit,
  };
}

export function QuickCapturePageContent({
  chromeless,
  hideHeader = false,
  session,
}: {
  readonly chromeless: boolean;
  readonly hideHeader?: boolean | undefined;
  readonly session: ReturnType<typeof useQuickCapturePageSession>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [composer, setComposer] = useState<ComposerState>({
    mode: "note", title: "", content: "", tagsCsv: "", submitting: false, voiceOpen: false, status: null,
  });
  const setStatus = useCallback(
    (status: { readonly kind: "success" | "error"; readonly text: string } | null) =>
      setComposer((prev) => ({ ...prev, status })),
    [],
  );
  const tagsInputRef = useRef<TagChipsInputHandle | null>(null);
  const { connState, setConnState, spaces, client } = session;
  const { clipUrlMutation, hasConnectionCreds, pendingOutboxCount, handleSubmit } = useQuickCapturePageSubmit(
    session, composer, setComposer, tagsInputRef,
  );
  const tagsQuery = useInkadeTags({ enabled: hasConnectionCreds });
  const tagSuggestions = useMemo<readonly TagSuggestionItem[]>(
    () =>
      (tagsQuery.data ?? []).map((entry) => ({
        tag: entry.displayName || entry.tagKey,
        count: entry.count,
      })),
    [tagsQuery.data],
  );
  const parsedTags = useMemo(() => parseCaptureTags(composer.tagsCsv), [composer.tagsCsv]);
  const modeOptions: readonly OptionDescriptor<QuickCaptureMode>[] = [
    { value: "note", label: t("desktop.modeNote") },
    { value: "clip-url", label: t("desktop.modeClipUrl") },
    { value: "daily", label: t("desktop.modeDaily") },
  ];

  return (
    <div className={cn("min-h-screen w-full bg-background text-foreground", chromeless ? "p-3.5" : "flex items-center justify-center p-4 sm:p-6")} data-slot="quick-capture-page">
      <div className={cn("flex flex-col gap-2.5", chromeless ? "min-h-full w-full" : "w-full max-w-xl rounded-xl border border-border bg-card p-4 shadow-sm")}>
        {hideHeader ? null : <QuickCapturePageHeader onToggleSettings={session.toggleSettings} />}
        {connState.showSettings ? (
          <QuickCaptureConnectionPanel
            onSave={() => { session.persistConnection(); setStatus({ kind: "success", text: t("desktop.connectionSaved") }); }}
            onServerUrlChange={(serverUrl) => setConnState((prev) => ({ ...prev, serverUrl }))}
            onTokenChange={(token) => setConnState((prev) => ({ ...prev, token }))}
            serverUrl={connState.serverUrl} token={connState.token}
          />
        ) : null}
        <SegmentedControl aria-label={t("desktop.quickCaptureTitle")} className="grid w-full grid-cols-3" role="group" size="sm">
          {modeOptions.map((option) => {
            const Icon = MODE_ICON_BY_ID[option.value];
            return (
              <SegmentedControlItem
                key={option.value}
                onClick={() => setComposer((prev) => ({ ...prev, mode: option.value }))}
                pressed={composer.mode === option.value}
              >
                <Icon className="size-3.5 shrink-0" />
                <span>{option.label}</span>
              </SegmentedControlItem>
            );
          })}
        </SegmentedControl>
        <form className="flex flex-1 flex-col gap-2" onSubmit={(e) => void handleSubmit(e)}>
          {composer.mode !== "daily" ? <Input onChange={(e) => setComposer((prev) => ({ ...prev, title: e.target.value }))} placeholder={t("desktop.titlePlaceholder")} size="sm" type="text" value={composer.title} /> : null}
          <RichMarkdownComposer
            ariaLabel={t("desktop.contentLabel")} autoFocus={!connState.showSettings} className="flex-1" minRows={4}
            onChange={(md) => setComposer((prev) => ({ ...prev, content: md, mode: prev.mode === "note" && isCaptureHttpUrl(md) ? "clip-url" : prev.mode }))}
            onFetchUrlTitle={hasConnectionCreds ? (url) => lookupCaptureUrlTitle(client, url) : undefined}
            onIngestUrl={hasConnectionCreds ? async (url) => {
              const resolvedSpaceId = connState.spaceId || spaces[0]?.id;
              const flushedTags = tagsInputRef.current?.flushPending();
              const tags = flushedTags && flushedTags.length > 0 ? flushedTags : parseCaptureTags(composer.tagsCsv);
              const res = await clipUrlMutation.mutateAsync({ url, ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}), tags, mirrorImages: true, saveHtmlSnapshot: true });
              setStatus({ kind: "success", text: t("desktop.captureSuccessDoc", { title: res.document.title }) });
              return { title: res.document.title, docId: res.document.id };
            } : undefined}
            onSubmit={() => void handleSubmit()}
            placeholder={t("desktop.contentPlaceholder", {
              modKey: detectPlatform() === "mac" ? "⌘" : "Ctrl",
            })}
            preset="composer" spaces={spaces} testId="quick-capture-page-composer" value={composer.content}
          />
          {composer.mode !== "daily" ? (
            <div className="flex items-start gap-2">
              <SpacePicker
                ariaLabel={t("desktop.spaceLabel")}
                className="flex-1"
                onChange={(next) => session.selectSpaceId(next)}
                placeholder={t("desktop.spaceLabel")}
                size="sm"
                spaces={spaces}
                testId="quick-capture-space-select"
                value={connState.spaceId || null}
              />
              <TagChipsInput
                className="flex-1"
                onChange={(next) => setComposer((prev) => ({ ...prev, tagsCsv: next.join(", ") }))}
                placeholder={t("desktop.tagsPlaceholder")}
                ref={tagsInputRef}
                suggestions={tagSuggestions}
                tags={parsedTags}
              />
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Button aria-expanded={composer.voiceOpen} data-testid="quick-capture-page-voice-toggle" onClick={() => setComposer((prev) => ({ ...prev, voiceOpen: !prev.voiceOpen }))} size="sm" type="button" variant={composer.voiceOpen ? "secondary" : "ghost"}>
                <MicrophoneAltIcon className="size-3.5" />
                <span>{t("voice.quickCaptureVoiceBtn")}</span>
              </Button>
              {pendingOutboxCount > 0 ? (
                <Badge data-testid="qc-offline-queued-badge" size="sm" variant="warning">{t("desktop.offlinePendingCount", { count: pendingOutboxCount })}</Badge>
              ) : (
                <span className="truncate text-[11px] text-muted-foreground">{t("desktop.quickCaptureSubtitle")}</span>
              )}
            </div>
            <Button disabled={!composer.content.trim()} loading={composer.submitting} size="sm" type="submit" variant="default">
              <SendIcon className="size-3.5" />
              <span>{t("desktop.submitCapture")}</span>
            </Button>
          </div>
          {composer.voiceOpen ? (
            <StandaloneVoiceCaptureBar
              client={client} onClose={() => setComposer((prev) => ({ ...prev, voiceOpen: false }))}
              onTranscribed={(res) => {
                if (res.document) setStatus({ kind: "success", text: t("desktop.captureSuccessDoc", { title: res.document.title }) });
                else if (res.text) setComposer((prev) => ({ ...prev, content: prev.content ? `${prev.content}\n\n${res.text}` : res.text }));
              }}
              spaceId={connState.spaceId || spaces[0]?.id} target={composer.mode === "daily" ? "daily" : "clip"} title={composer.title} userNotesMarkdown={composer.content}
            />
          ) : null}
        </form>
        {composer.status ? (
          <InlineCallout
            actions={
              composer.status.kind === "error" && composer.content.trim() ? (
                <CopyButton
                  copiedLabel={t("desktop.draftCopiedToast")}
                  label={t("desktop.copyDraftAction")}
                  showLabel
                  size="xs"
                  value={[composer.title.trim(), composer.content.trim()].filter(Boolean).join("\n\n")}
                  variant="outline"
                />
              ) : undefined
            }
            className="px-2.5 py-1.5"
            role="status"
            testId="quick-capture-status"
            tone={composer.status.kind === "success" ? "success" : "danger"}
          >
            <div className="flex flex-col gap-1">
              <span>{composer.status.text}</span>
              {composer.status.kind === "error" && composer.status.technicalDetail ? (
                <details className="text-[11px] opacity-85">
                  <summary className="cursor-pointer select-none">{t("common.errorTechnicalDetails")}</summary>
                  <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono">
                    {composer.status.technicalDetail}
                  </pre>
                </details>
              ) : null}
            </div>
          </InlineCallout>
        ) : null}
      </div>
    </div>
  );
}
