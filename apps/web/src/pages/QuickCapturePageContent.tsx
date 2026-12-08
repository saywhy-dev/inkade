import { asSpaceId, todayLocalDateString, type Space, type SpaceId } from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { DEFAULT_QUICK_CAPTURE_SHORTCUT, toggleQuickCaptureWindow } from "@inkade/desktop/bridge";
import { setInkadeLocale, useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeMutation,
  useLocalFirstCreateDocument,
  useLocalFirstDailyAppend,
  useLocalFirstOutlineBatch,
  useOptionalSyncEngine,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { Badge, Button, cn, Input, Select, SelectItem, SelectPopup, SelectTrigger, SelectValue, SpaceIcon } from "@inkade/ui";
import { CalendarPlusIcon, CloseIcon, GlobeIcon, MicrophoneAltIcon, SendIcon, SparklesIcon, TranslateIcon, TuningIcon } from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useState } from "react";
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

export type QuickCaptureMode = "note" | "clip-url" | "daily";

interface ComposerState {
  readonly mode: QuickCaptureMode;
  readonly title: string;
  readonly content: string;
  readonly tagsCsv: string;
  readonly submitting: boolean;
  readonly voiceOpen: boolean;
  readonly status: { readonly kind: "success" | "error"; readonly text: string } | null;
}

const MODE_ICON_BY_ID: Readonly<Record<QuickCaptureMode, React.ComponentType<{ readonly className?: string }>>> = {
  note: SparklesIcon,
  "clip-url": GlobeIcon,
  daily: CalendarPlusIcon,
};

function resolveSpaceLabel(spaces: readonly Space[], spaceId: SpaceId | "", fallback: string): React.ReactNode {
  const active = spaces.find((s) => s.id === spaceId);
  if (!active) return fallback;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <SpaceIcon color={active.color} icon={active.icon} size="xs" />
      <span className="truncate">{active.name}</span>
    </span>
  );
}

function QuickCapturePageHeader({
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
            {t("desktop.shortcutHint", { shortcut: DEFAULT_QUICK_CAPTURE_SHORTCUT })}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <Button
          aria-label={t("desktop.languageToggle")}
          onClick={() => {
            const next = locale === "zh-CN" ? "en-US" : "zh-CN";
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
          <CloseIcon className="size-3.5" />
        </Button>
      </div>
    </header>
  );
}

function useQuickCapturePageSubmit(
  session: ReturnType<typeof useQuickCapturePageSession>,
  composer: ComposerState,
  setComposer: React.Dispatch<React.SetStateAction<ComposerState>>,
) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const syncState = useSyncEngineState();
  const localFirstCreateDoc = useLocalFirstCreateDocument();
  const localFirstDailyAppend = useLocalFirstDailyAppend();
  const localFirstOutlineBatch = useLocalFirstOutlineBatch();
  const isOffline = isCaptureCurrentlyOffline(syncState?.online);
  const hasConnectionCreds = Boolean(session.connState.serverUrl.trim() && session.connState.token.trim());

  const clipUrlMutation = useInkadeMutation({
    mutationFn: (
      sdkClient,
      vars: { readonly url: string; readonly spaceId?: SpaceId; readonly title?: string; readonly tags: readonly string[]; readonly mirrorImages?: boolean; readonly saveHtmlSnapshot?: boolean },
    ) => {
      if (isCaptureCurrentlyOffline(syncCtx?.engine?.getState().online)) {
        throw new Error(t("sync.statusOffline"));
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
    const tags = parseCaptureTags(composer.tagsCsv);
    try {
      let successText: string;
      if (composer.mode === "clip-url") {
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
        if (!targetSpaceId) throw new Error(t("desktop.connectionNotSet"));
        const res = await localFirstCreateDoc.mutateAsync({
          spaceId: targetSpaceId, kind: "clip",
          title: inferCaptureTitle(rawContent, composer.title, t("common.untitled"), 80),
          contentMarkdown: rawContent, tags,
        });
        successText = isOffline ? t("desktop.offlineQueuedStatus") : t("desktop.captureSuccessDoc", { title: res.document.title });
      }
      setComposer((prev) => ({ ...prev, title: "", content: "", tagsCsv: "", status: { kind: "success", text: successText } }));
    } catch (err) {
      setComposer((prev) => ({ ...prev, status: { kind: "error", text: t("desktop.captureFailed", { error: err instanceof Error ? err.message : String(err) }) } }));
    } finally {
      setComposer((prev) => ({ ...prev, submitting: false }));
    }
  }, [clipUrlMutation, composer, hasConnectionCreds, isOffline, localFirstCreateDoc, localFirstDailyAppend, localFirstOutlineBatch, queryClient, session, setComposer, syncCtx, t]);

  return {
    clipUrlMutation,
    hasConnectionCreds,
    pendingOutboxCount: syncState?.pendingCount ?? 0,
    handleSubmit,
  };
}

export function QuickCapturePageContent({
  chromeless,
  session,
}: {
  readonly chromeless: boolean;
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
  const { connState, setConnState, spaces, client } = session;
  const { clipUrlMutation, hasConnectionCreds, pendingOutboxCount, handleSubmit } = useQuickCapturePageSubmit(
    session, composer, setComposer,
  );
  const modeOptions: readonly OptionDescriptor<QuickCaptureMode>[] = [
    { value: "note", label: t("desktop.modeNote") },
    { value: "clip-url", label: t("desktop.modeClipUrl") },
    { value: "daily", label: t("desktop.modeDaily") },
  ];

  return (
    <div className={cn("min-h-screen w-full bg-background text-foreground", chromeless ? "p-3.5" : "flex items-center justify-center p-4 sm:p-6")} data-slot="quick-capture-page">
      <div className={cn("flex flex-col gap-2.5", chromeless ? "min-h-[calc(100vh-1.75rem)] w-full" : "w-full max-w-xl rounded-xl border border-border bg-card p-4 shadow-sm")}>
        <QuickCapturePageHeader onToggleSettings={() => setConnState((prev) => ({ ...prev, showSettings: !prev.showSettings }))} />
        {connState.showSettings ? (
          <QuickCaptureConnectionPanel
            onSave={() => { session.persistConnection(); setStatus({ kind: "success", text: t("desktop.connectionSaved") }); }}
            onServerUrlChange={(serverUrl) => setConnState((prev) => ({ ...prev, serverUrl }))}
            onTokenChange={(token) => setConnState((prev) => ({ ...prev, token }))}
            serverUrl={connState.serverUrl} token={connState.token}
          />
        ) : null}
        <div className="grid grid-cols-3 gap-1.5" role="group">
          {modeOptions.map((option) => {
            const Icon = MODE_ICON_BY_ID[option.value];
            return (
              <Button key={option.value} onClick={() => setComposer((prev) => ({ ...prev, mode: option.value }))} size="sm" type="button" variant={composer.mode === option.value ? "secondary" : "outline"}>
                <Icon className="size-3.5" />
                <span>{option.label}</span>
              </Button>
            );
          })}
        </div>
        <form className="flex flex-1 flex-col gap-2" onSubmit={(e) => void handleSubmit(e)}>
          {composer.mode !== "daily" ? <Input onChange={(e) => setComposer((prev) => ({ ...prev, title: e.target.value }))} placeholder={t("desktop.titlePlaceholder")} size="sm" type="text" value={composer.title} /> : null}
          <RichMarkdownComposer
            ariaLabel={t("desktop.contentLabel")} autoFocus className="flex-1" minRows={4}
            onChange={(md) => setComposer((prev) => ({ ...prev, content: md, mode: prev.mode === "note" && isCaptureHttpUrl(md) ? "clip-url" : prev.mode }))}
            onFetchUrlTitle={hasConnectionCreds ? (url) => lookupCaptureUrlTitle(client, url) : undefined}
            onIngestUrl={hasConnectionCreds ? async (url) => {
              const resolvedSpaceId = connState.spaceId || spaces[0]?.id;
              const res = await clipUrlMutation.mutateAsync({ url, ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}), tags: parseCaptureTags(composer.tagsCsv), mirrorImages: true, saveHtmlSnapshot: true });
              setStatus({ kind: "success", text: t("desktop.captureSuccessDoc", { title: res.document.title }) });
              return { title: res.document.title, docId: res.document.id };
            } : undefined}
            onSubmit={() => void handleSubmit()} placeholder={t("desktop.contentPlaceholder")} preset="composer" spaces={spaces} testId="quick-capture-page-composer" value={composer.content}
          />
          {composer.mode !== "daily" ? (
            <div className="flex gap-2">
              <Select onValueChange={(raw) => session.selectSpaceId(raw.trim() ? asSpaceId(raw.trim()) : "")} value={connState.spaceId}>
                <SelectTrigger aria-label={t("desktop.spaceLabel")} className="flex-1" data-testid="quick-capture-space-select" size="sm">
                  <SelectValue placeholder={t("desktop.spaceLabel")}>{resolveSpaceLabel(spaces, connState.spaceId, t("desktop.spaceLabel"))}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="start">
                  {spaces.map((space) => (
                    <SelectItem key={space.id} value={space.id}>
                      <span className="inline-flex min-w-0 items-center gap-1.5"><SpaceIcon color={space.color} icon={space.icon} size="xs" /><span className="truncate">{space.name}</span></span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Input className="flex-1" onChange={(e) => setComposer((prev) => ({ ...prev, tagsCsv: e.target.value }))} placeholder={t("desktop.tagsPlaceholder")} size="sm" type="text" value={composer.tagsCsv} />
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Button aria-expanded={composer.voiceOpen} data-testid="quick-capture-page-voice-toggle" onClick={() => setComposer((prev) => ({ ...prev, voiceOpen: !prev.voiceOpen }))} size="xs" type="button" variant={composer.voiceOpen ? "secondary" : "ghost"}>
                <MicrophoneAltIcon className="size-3.5" />
                <span>{t("voice.quickCaptureVoiceBtn")}</span>
              </Button>
              {pendingOutboxCount > 0 ? (
                <Badge data-testid="qc-offline-queued-badge" size="sm" variant="warning">{t("desktop.offlinePendingCount", { count: pendingOutboxCount })}</Badge>
              ) : (
                <span className="truncate text-[11px] text-muted-foreground">{t("desktop.quickCaptureSubtitle")}</span>
              )}
            </div>
            <Button disabled={composer.submitting || !composer.content.trim()} size="sm" type="submit" variant="default">
              <SendIcon className="size-3.5" />
              <span>{composer.submitting ? t("desktop.submittingCapture") : t("desktop.submitCapture")}</span>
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
          <div className={cn("rounded-md border px-2.5 py-1.5 text-xs", composer.status.kind === "success" ? "border-success/30 bg-success/10 text-success-text" : "border-destructive/30 bg-destructive/10 text-destructive")} role="status">
            {composer.status.text}
          </div>
        ) : null}
      </div>
    </div>
  );
}
