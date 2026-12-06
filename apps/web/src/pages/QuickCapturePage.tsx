import {
  asSpaceId,
  asWorkspaceId,
  buildOutlineBatchOpsFromMarkdown,
  DEFAULT_SERVER_URL,
  parseIndentedMarkdownToOutlineEntries,
  todayLocalDateString,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import {
  DEFAULT_QUICK_CAPTURE_SHORTCUT,
  toggleQuickCaptureWindow,
} from "@inkade/desktop/bridge";
import {
  setInkadeLocale,
  useInkadeLocale,
  useInkadeTranslation,
} from "@inkade/i18n";
import { createInkadeClient, isInkadeApiError } from "@inkade/sdk";
import {
  enqueueOfflineMutationWithCache,
  flushOfflineMutationQueue,
  type OfflineCacheBackend,
  type OfflineQueuedMutation,
} from "@inkade/sdk/offline";
import {
  Badge,
  Button,
  cn,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SpaceIcon,
} from "@inkade/ui";
import { CalendarPlusIcon } from "@solar-icons/react/linear/calendar-plus";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { GlobeIcon } from "@solar-icons/react/linear/globe";
import { Microphone3Icon } from "@solar-icons/react/linear/microphone-3";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { TranslateIcon } from "@solar-icons/react/linear/translate";
import { Tuning2Icon } from "@solar-icons/react/linear/tuning-2";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StandaloneVoiceCaptureBar } from "../components/VoiceCaptureBar.tsx";
import {
  DESKTOP_SERVER_URL_KEY,
  DESKTOP_SPACE_ID_KEY,
  DESKTOP_TOKEN_STORAGE_KEY,
  getStoredBearerToken,
  TOKEN_STORAGE_KEY,
} from "../lib/api.ts";
import { hasActiveOverlayInDom, isImeEvent } from "../lib/shortcuts.ts";

export type QuickCaptureMode = "note" | "clip-url" | "daily";

export interface QuickCapturePageProps {
  readonly chromeless?: boolean | undefined;
}

const STORAGE_KEYS = {
  serverUrl: DESKTOP_SERVER_URL_KEY,
  token: DESKTOP_TOKEN_STORAGE_KEY,
  spaceId: DESKTOP_SPACE_ID_KEY,
  cachedSpaces: "inkade:qc-cached-spaces:v1",
  offlineQueue: "inkade:qc-offline-queue:v1",
} as const;

function readCachedSpaces(): readonly Space[] {
  const raw = readStorage(STORAGE_KEYS.cachedSpaces, "");
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Space[]) : [];
  } catch {
    return [];
  }
}

function writeCachedSpaces(nextSpaces: readonly Space[]): void {
  if (typeof globalThis.localStorage === "undefined") return;
  try {
    if (nextSpaces.length === 0) {
      globalThis.localStorage.removeItem(STORAGE_KEYS.cachedSpaces);
    } else {
      globalThis.localStorage.setItem(STORAGE_KEYS.cachedSpaces, JSON.stringify(nextSpaces));
    }
  } catch {
    // ignore storage errors
  }
}

function createQuickCaptureOfflineBackend(): OfflineCacheBackend {
  const readList = (): OfflineQueuedMutation[] => {
    const raw = readStorage(STORAGE_KEYS.offlineQueue, "");
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as OfflineQueuedMutation[]) : [];
    } catch {
      return [];
    }
  };
  const writeList = (items: readonly OfflineQueuedMutation[]): void => {
    if (typeof globalThis.localStorage === "undefined") return;
    try {
      if (items.length === 0) {
        globalThis.localStorage.removeItem(STORAGE_KEYS.offlineQueue);
      } else {
        globalThis.localStorage.setItem(STORAGE_KEYS.offlineQueue, JSON.stringify(items));
      }
    } catch {
      // ignore storage errors
    }
  };
  return {
    getDocument: () => Promise.resolve(null),
    listDocuments: () => Promise.resolve([]),
    putDocument: () => Promise.resolve(),
    deleteDocument: () => Promise.resolve(),
    listMutations: () => Promise.resolve(readList()),
    putMutation: (mutation) => {
      const current = readList().filter((m) => m.id !== mutation.id);
      current.push(mutation);
      writeList(current);
      return Promise.resolve();
    },
    deleteMutation: (id) => {
      writeList(readList().filter((m) => m.id !== id));
      return Promise.resolve();
    },
    clearMutations: () => {
      writeList([]);
      return Promise.resolve();
    },
  };
}

function isNetworkLikeError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (isInkadeApiError(error)) {
    return error.status === 0 || error.status >= 502;
  }
  return error instanceof TypeError;
}

function readStorage(key: string, fallback = ""): string {
  if (typeof globalThis.localStorage === "undefined") return fallback;
  try {
    return globalThis.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: string): void {
  if (typeof globalThis.localStorage === "undefined") return;
  try {
    globalThis.localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，]/)) {
    const cleaned = part.trim().replace(/^#+/, "");
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

function isHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  return /^https?:\/\/\S+$/i.test(trimmed);
}

export function QuickCapturePage({
  chromeless = false,
}: QuickCapturePageProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale, setLocale } = useInkadeLocale();

  const [serverUrl, setServerUrl] = useState(() =>
    readStorage(STORAGE_KEYS.serverUrl, DEFAULT_SERVER_URL),
  );
  const [token, setToken] = useState(
    () => readStorage(STORAGE_KEYS.token, "") || getStoredBearerToken() || "",
  );
  const [spaceId, setSpaceId] = useState<SpaceId | "">(() => {
    const raw = readStorage(STORAGE_KEYS.spaceId, "").trim();
    return raw ? asSpaceId(raw) : "";
  });
  const spaceIdRef = useRef(spaceId);
  spaceIdRef.current = spaceId;

  const [spaces, setSpaces] = useState<readonly Space[]>(() => {
    const initialToken = readStorage(STORAGE_KEYS.token, "") || getStoredBearerToken() || "";
    return initialToken ? readCachedSpaces() : [];
  });
  const [showSettings, setShowSettings] = useState(
    () => !(readStorage(STORAGE_KEYS.token, "") || getStoredBearerToken()),
  );
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const offlineBackend = useMemo(() => createQuickCaptureOfflineBackend(), []);

  const [mode, setMode] = useState<QuickCaptureMode>("note");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [tagsCsv, setTagsCsv] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<{
    readonly kind: "success" | "error";
    readonly text: string;
  } | null>(null);

  const client = useMemo(
    () =>
      createInkadeClient({
        baseUrl: serverUrl.trim().replace(/\/+$/, "") || DEFAULT_SERVER_URL,
        token: token.trim(),
      }),
    [serverUrl, token],
  );

  const refreshPendingOfflineCount = useCallback(async () => {
    const items = await offlineBackend.listMutations();
    setPendingOfflineCount(items.length);
  }, [offlineBackend]);

  const flushOfflineQueue = useCallback(async () => {
    if (!serverUrl.trim() || !token.trim()) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const pending = await offlineBackend.listMutations();
    if (pending.length === 0) {
      setPendingOfflineCount(0);
      return;
    }
    try {
      const res = await flushOfflineMutationQueue(offlineBackend, client, {
        respectBackoff: false,
        maxRetryAttempts: 6,
      });
      await refreshPendingOfflineCount();
      if (res.applied.length > 0) {
        setStatus({
          kind: "success",
          text: t("desktop.offlineFlushedStatus", { count: res.applied.length }),
        });
      }
    } catch {
      // keep items queued for the next reconnect
    }
  }, [client, offlineBackend, refreshPendingOfflineCount, serverUrl, t, token]);

  useEffect(() => {
    void refreshPendingOfflineCount();
    void flushOfflineQueue();
    const onOnline = () => {
      void flushOfflineQueue();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [flushOfflineQueue, refreshPendingOfflineCount]);

  useEffect(() => {
    if (!serverUrl.trim() || !token.trim()) {
      setSpaces([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const whoami = await client.auth.whoami();
        if (cancelled) return;
        const visible = whoami.visibleSpaces.filter((s) => s.archivedAt === null);
        setSpaces(visible);
        writeCachedSpaces(visible);
        if (!spaceIdRef.current && visible[0]) {
          const inbox = visible.find((s) => s.slug === "inbox") ?? visible[0];
          setSpaceId(inbox.id);
          writeStorage(STORAGE_KEYS.spaceId, inbox.id);
        }
      } catch {
        // leave cached spaces intact for offline-first capture
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, serverUrl, token]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null) {
        setToken("");
        setSpaces([]);
        writeCachedSpaces([]);
        setSpaceId("");
        setShowSettings(true);
        return;
      }
      if (event.key === STORAGE_KEYS.token) {
        const nextDesktopToken = (event.newValue ?? readStorage(STORAGE_KEYS.token, "")).trim();
        if (!nextDesktopToken) {
          setToken("");
          setSpaces([]);
          writeCachedSpaces([]);
          setSpaceId("");
          setShowSettings(true);
        } else {
          setToken(nextDesktopToken);
        }
      } else if (event.key === TOKEN_STORAGE_KEY) {
        const nextDesktopToken = readStorage(STORAGE_KEYS.token, "").trim();
        const nextAuthToken = (event.newValue ?? getStoredBearerToken() ?? "").trim();
        if (!nextDesktopToken && !nextAuthToken) {
          setToken("");
          setSpaces([]);
          writeCachedSpaces([]);
          setSpaceId("");
          setShowSettings(true);
        }
      }
      if (event.key === STORAGE_KEYS.spaceId) {
        const nextSpace = (event.newValue ?? readStorage(STORAGE_KEYS.spaceId, "")).trim();
        setSpaceId(nextSpace ? asSpaceId(nextSpace) : "");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (isHttpUrl(content) && mode === "note") {
      setMode("clip-url");
    }
  }, [content, mode]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.defaultPrevented || isImeEvent(event) || hasActiveOverlayInDom()) {
          return;
        }
        event.preventDefault();
        if (showSettings) {
          setShowSettings(false);
          return;
        }
        void toggleQuickCaptureWindow(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showSettings]);

  const handleSaveConnection = () => {
    const cleanUrl = serverUrl.trim().replace(/\/+$/, "");
    const cleanToken = token.trim();
    writeStorage(STORAGE_KEYS.serverUrl, cleanUrl);
    writeStorage(STORAGE_KEYS.token, cleanToken);
    writeStorage(STORAGE_KEYS.spaceId, spaceId);
    setShowSettings(false);
    setStatus({ kind: "success", text: t("desktop.connectionSaved") });
  };

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const rawContent = content.trim();
    if (!rawContent || submitting) return;

    if (!serverUrl.trim() || !token.trim()) {
      setShowSettings(true);
      setStatus({ kind: "error", text: t("desktop.connectionNotSet") });
      return;
    }

    setSubmitting(true);
    setStatus(null);
    const tags = parseTags(tagsCsv);

    const queueLocally = async (): Promise<boolean> => {
      const mutationId = `qc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      if (mode === "daily") {
        await enqueueOfflineMutationWithCache(
          offlineBackend,
          {
            kind: "daily_append",
            workspaceId: asWorkspaceId("ws_default"),
            date: todayLocalDateString(),
            input: { contentMarkdown: rawContent },
          },
          mutationId,
        );
        await refreshPendingOfflineCount();
        setStatus({ kind: "success", text: t("desktop.offlineQueuedStatus") });
        setTitle("");
        setContent("");
        setTagsCsv("");
        return true;
      }
      if (mode === "note") {
        const targetSpaceId = spaceId || spaces[0]?.id;
        if (!targetSpaceId) return false;
        const inferredTitle =
          title.trim() ||
          rawContent.split(/\r?\n/)[0]?.replace(/^#+\s*/, "").slice(0, 80) ||
          t("common.untitled");
        await enqueueOfflineMutationWithCache(
          offlineBackend,
          {
            kind: "create_document",
            workspaceId: asWorkspaceId("ws_default"),
            input: {
              spaceId: targetSpaceId,
              kind: "clip",
              title: inferredTitle,
              contentMarkdown: rawContent,
              tags,
            },
          },
          mutationId,
        );
        await refreshPendingOfflineCount();
        setStatus({ kind: "success", text: t("desktop.offlineQueuedStatus") });
        setTitle("");
        setContent("");
        setTagsCsv("");
        return true;
      }
      return false;
    };

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      try {
        const queued = await queueLocally();
        setSubmitting(false);
        if (queued) return;
      } catch (error) {
        setStatus({
          kind: "error",
          text: t("desktop.captureFailed", {
            error: error instanceof Error ? error.message : String(error),
          }),
        });
        setSubmitting(false);
        return;
      }
    }

    try {
      if (mode === "clip-url") {
        const resolvedSpaceId = spaceId || undefined;
        const res = await client.clips.ingestUrl({
          url: rawContent,
          ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}),
          ...(title.trim() ? { title: title.trim() } : {}),
          tags,
        });
        setStatus({
          kind: "success",
          text: t("desktop.captureSuccessDoc", { title: res.document.title }),
        });
      } else if (mode === "daily") {
        const daily = await client.documents.getDaily(todayLocalDateString());
        const entries = parseIndentedMarkdownToOutlineEntries(rawContent);
        const structured =
          entries.length > 1 ||
          (entries.length === 1 &&
            ((entries[0]?.children.length ?? 0) > 0 || rawContent.includes("\n")));
        if (structured) {
          const ops = buildOutlineBatchOpsFromMarkdown(rawContent, { tempIdPrefix: "qcp_" });
          await client.outlineNodes.batch({
            documentId: daily.document.id,
            operations: ops,
          });
        } else {
          await client.outlineNodes.create({
            documentId: daily.document.id,
            contentMarkdown: rawContent,
          });
        }
        setStatus({
          kind: "success",
          text: t("desktop.captureSuccessDaily"),
        });
      } else {
        const targetSpaceId = spaceId || spaces[0]?.id;
        if (!targetSpaceId) {
          throw new Error(t("desktop.connectionNotSet"));
        }
        const inferredTitle =
          title.trim() ||
          rawContent.split(/\r?\n/)[0]?.replace(/^#+\s*/, "").slice(0, 80) ||
          t("common.untitled");
        const doc = await client.documents.create({
          spaceId: targetSpaceId,
          kind: "clip",
          title: inferredTitle,
          contentMarkdown: rawContent,
          tags,
        });
        setStatus({
          kind: "success",
          text: t("desktop.captureSuccessDoc", { title: doc.title }),
        });
      }

      setTitle("");
      setContent("");
      setTagsCsv("");
    } catch (error) {
      if (isNetworkLikeError(error)) {
        try {
          const queued = await queueLocally();
          if (queued) return;
        } catch {
          // Fall through to surface the capture error below.
        }
      }
      setStatus({
        kind: "error",
        text: t("desktop.captureFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleLocale = () => {
    const next = locale === "zh-CN" ? "en-US" : "zh-CN";
    setInkadeLocale(next);
    setLocale(next);
  };

  return (
    <div
      className={cn(
        "min-h-screen w-full bg-background text-foreground",
        chromeless ? "p-3.5" : "flex items-center justify-center p-4 sm:p-6",
      )}
      data-slot="quick-capture-page"
    >
      <div
        className={cn(
          "flex flex-col gap-2.5",
          chromeless
            ? "min-h-[calc(100vh-1.75rem)] w-full"
            : "w-full max-w-xl rounded-xl border border-border bg-card p-4 shadow-sm",
        )}
      >
        <header className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <SparklesIcon className="size-3.5" />
            </span>
            <div>
              <div className="text-sm font-semibold leading-tight">
                {t("desktop.quickCaptureTitle")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t("desktop.shortcutHint", { shortcut: DEFAULT_QUICK_CAPTURE_SHORTCUT })}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              aria-label={t("desktop.languageToggle")}
              onClick={handleToggleLocale}
              size="icon-sm"
              title={t("desktop.languageToggle")}
              type="button"
              variant="outline"
            >
              <TranslateIcon className="size-3.5" />
            </Button>
            <Button
              aria-label={t("desktop.configureConnection")}
              onClick={() => setShowSettings((prev) => !prev)}
              size="icon-sm"
              title={t("desktop.configureConnection")}
              type="button"
              variant="outline"
            >
              <Tuning2Icon className="size-3.5" />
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

        {showSettings ? (
          <section className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-2.5">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>{t("desktop.serverUrlLabel")}</span>
              <Input
                onChange={(e) => setServerUrl(e.target.value)}
                size="sm"
                type="url"
                value={serverUrl}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>{t("desktop.tokenLabel")}</span>
              <Input
                onChange={(e) => setToken(e.target.value)}
                size="sm"
                type="password"
                value={token}
              />
            </label>
            <Button onClick={handleSaveConnection} size="sm" type="button" variant="default">
              {t("desktop.saveConnection")}
            </Button>
          </section>
        ) : null}

        <div className="grid grid-cols-3 gap-1.5" role="group">
          <Button
            onClick={() => setMode("note")}
            size="sm"
            type="button"
            variant={mode === "note" ? "secondary" : "outline"}
          >
            <SparklesIcon className="size-3.5" />
            <span>{t("desktop.modeNote")}</span>
          </Button>
          <Button
            onClick={() => setMode("clip-url")}
            size="sm"
            type="button"
            variant={mode === "clip-url" ? "secondary" : "outline"}
          >
            <GlobeIcon className="size-3.5" />
            <span>{t("desktop.modeClipUrl")}</span>
          </Button>
          <Button
            onClick={() => setMode("daily")}
            size="sm"
            type="button"
            variant={mode === "daily" ? "secondary" : "outline"}
          >
            <CalendarPlusIcon className="size-3.5" />
            <span>{t("desktop.modeDaily")}</span>
          </Button>
        </div>

        <form
          className="flex flex-1 flex-col gap-2"
          onSubmit={(e) => void handleSubmit(e)}
        >
          {mode !== "daily" ? (
            <Input
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("desktop.titlePlaceholder")}
              size="sm"
              type="text"
              value={title}
            />
          ) : null}

          <RichMarkdownComposer
            ariaLabel={t("desktop.contentLabel")}
            autoFocus
            className="flex-1"
            minRows={4}
            onChange={(md) => setContent(md)}
            onFetchUrlTitle={
              serverUrl.trim() && token.trim()
                ? async (url) => {
                    try {
                      const lookup = await client.clips.lookup(url);
                      return lookup.found && lookup.document?.title
                        ? { title: lookup.document.title }
                        : null;
                    } catch {
                      return null;
                    }
                  }
                : undefined
            }
            onIngestUrl={
              serverUrl.trim() && token.trim()
                ? async (url) => {
                    const resolvedSpaceId = spaceId || spaces[0]?.id;
                    const res = await client.clips.ingestUrl({
                      url,
                      ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}),
                      tags: parseTags(tagsCsv),
                      mirrorImages: true,
                      saveHtmlSnapshot: true,
                    });
                    setStatus({
                      kind: "success",
                      text: t("desktop.captureSuccessDoc", { title: res.document.title }),
                    });
                    return { title: res.document.title, docId: res.document.id };
                  }
                : undefined
            }
            onSubmit={() => void handleSubmit()}
            placeholder={t("desktop.contentPlaceholder")}
            preset="composer"
            spaces={spaces}
            testId="quick-capture-page-composer"
            value={content}
          />

          {mode !== "daily" ? (
            <div className="flex gap-2">
              <Select
                onValueChange={(raw) => {
                  const trimmed = raw.trim();
                  const next: SpaceId | "" = trimmed ? asSpaceId(trimmed) : "";
                  setSpaceId(next);
                  writeStorage(STORAGE_KEYS.spaceId, next);
                }}
                value={spaceId}
              >
                <SelectTrigger
                  aria-label={t("desktop.spaceLabel")}
                  className="flex-1"
                  data-testid="quick-capture-space-select"
                  size="sm"
                >
                  <SelectValue placeholder={t("desktop.spaceLabel")}>
                    {(() => {
                      const active = spaces.find((s) => s.id === spaceId);
                      return active ? (
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          <SpaceIcon color={active.color} icon={active.icon} size="xs" />
                          <span className="truncate">{active.name}</span>
                        </span>
                      ) : (
                        t("desktop.spaceLabel")
                      );
                    })()}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="start">
                  {spaces.map((space) => (
                    <SelectItem key={space.id} value={space.id}>
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <SpaceIcon color={space.color} icon={space.icon} size="xs" />
                        <span className="truncate">{space.name}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Input
                className="flex-1"
                onChange={(e) => setTagsCsv(e.target.value)}
                placeholder={t("desktop.tagsPlaceholder")}
                size="sm"
                type="text"
                value={tagsCsv}
              />
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Button
                aria-expanded={voiceOpen}
                data-testid="quick-capture-page-voice-toggle"
                onClick={() => setVoiceOpen((prev) => !prev)}
                size="xs"
                type="button"
                variant={voiceOpen ? "secondary" : "ghost"}
              >
                <Microphone3Icon className="size-3.5" />
                <span>{t("voice.quickCaptureVoiceBtn")}</span>
              </Button>
              {pendingOfflineCount > 0 ? (
                <Badge
                  data-testid="qc-offline-queued-badge"
                  size="sm"
                  variant="warning"
                >
                  {t("desktop.offlinePendingCount", { count: pendingOfflineCount })}
                </Badge>
              ) : (
                <span className="truncate text-[11px] text-muted-foreground">
                  {t("desktop.quickCaptureSubtitle")}
                </span>
              )}
            </div>
            <Button
              disabled={submitting || !content.trim()}
              size="sm"
              type="submit"
              variant="default"
            >
              <PlaneIcon className="size-3.5" />
              <span>
                {submitting ? t("desktop.submittingCapture") : t("desktop.submitCapture")}
              </span>
            </Button>
          </div>
          {voiceOpen && (
            <StandaloneVoiceCaptureBar
              client={client}
              onClose={() => setVoiceOpen(false)}
              onTranscribed={(res) => {
                if (res.document) {
                  setStatus({
                    kind: "success",
                    text: t("desktop.captureSuccessDoc", { title: res.document.title }),
                  });
                } else if (res.text) {
                  setContent((prev) => (prev ? `${prev}\n\n${res.text}` : res.text));
                }
              }}
              spaceId={spaceId || spaces[0]?.id}
              target={mode === "daily" ? "daily" : "clip"}
              title={title}
              userNotesMarkdown={content}
            />
          )}
        </form>

        {status ? (
          <div
            className={cn(
              "rounded-md border px-2.5 py-1.5 text-xs",
              status.kind === "success"
                ? "border-success/30 bg-success/10 text-success-text"
                : "border-destructive/30 bg-destructive/10 text-destructive",
            )}
            role="status"
          >
            {status.text}
          </div>
        ) : null}
      </div>
    </div>
  );
}
