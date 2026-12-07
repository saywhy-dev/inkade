import {
  asSpaceId,
  asWorkspaceId,
  formatLocalIsoDate,
  parseTagListInput,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, isLikelyNetworkError, type InkadeClient } from "@inkade/sdk";
import { useQuery } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  captureOfflineNote,
  mobileQueryClient,
  useInkadeClient,
} from "../api/client.ts";
import {
  parseCaptureIncomingParams,
  type CaptureIncomingParams,
  type CaptureTarget,
} from "../lib/capture-intent.ts";
import { formatErrorMessage } from "../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { isStrictHttpUrl } from "../lib/url.ts";
import {
  deriveCaptureTitle,
  resolveDefaultCaptureSpaceId,
  selectActiveSpaces,
} from "../lib/view-models.ts";
import { useAppStore } from "../store/app-store.ts";

export interface CaptureFormState {
  readonly target: CaptureTarget;
  readonly content: string;
  readonly url: string;
  readonly title: string;
  readonly tagsRaw: string;
}

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];
type ShowToastFn = ReturnType<typeof useAppStore.getState>["showToast"];

async function submitClipCapture(ctx: {
  readonly cleanUrl: string;
  readonly rawTitle: string;
  readonly tags: readonly string[];
  readonly spaceId: SpaceId | undefined;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
}): Promise<boolean> {
  if (!isStrictHttpUrl(ctx.cleanUrl)) {
    ctx.showToast({ message: ctx.t("mobile.capture.emptyError"), tone: "warning" });
    return false;
  }
  if (!ctx.client || !ctx.isOnline) {
    ctx.showToast({ message: ctx.t("mobile.offline.bannerOffline"), tone: "warning" });
    return false;
  }
  const cleanTitle = ctx.rawTitle.trim();
  const res = await ctx.client.clips.ingestUrl({
    url: ctx.cleanUrl,
    ...(ctx.spaceId ? { spaceId: ctx.spaceId } : {}),
    ...(cleanTitle ? { title: cleanTitle } : {}),
    tags: [...ctx.tags],
    mirrorImages: true,
    saveHtmlSnapshot: true,
  });
  await mobileQueryClient.invalidateQueries({ queryKey: ["inkade", "documents"] });
  await mobileQueryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
  useAppStore.getState().bumpWebRefresh();
  void triggerOutcomeHaptic(ctx.hapticsEnabled, "success");
  ctx.showToast({
    message: ctx.t("mobile.capture.clippedUrlToast", {
      title: res.document.title,
      images: res.mirroredImages,
    }),
    tone: "success",
  });
  return true;
}

function dismissCaptureScreen(): void {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace("/(tabs)/daily");
  }
}

async function submitDailyCapture(ctx: {
  readonly cleanContent: string;
  readonly tags: readonly string[];
  readonly workspaceId: WorkspaceId;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
}): Promise<void> {
  const today = formatLocalIsoDate(new Date());
  const tagSuffix = ctx.tags.length > 0 ? ` ${ctx.tags.map((tg) => `#${tg}`).join(" ")}` : "";
  const body = `${ctx.cleanContent}${tagSuffix}`;
  const enqueue = async () => {
    await captureOfflineNote({
      target: "daily",
      clientId: "cli_mobile_capture",
      workspaceId: ctx.workspaceId,
      date: today,
      contentMarkdown: body,
      checked: null,
    });
    useAppStore.getState().bumpWebRefresh();
    ctx.showToast({ message: ctx.t("mobile.offline.queuedWriteToast"), tone: "warning" });
  };

  if (!ctx.client || !ctx.isOnline) {
    await enqueue();
    return;
  }

  try {
    const daily = await ctx.client.documents.getDaily(today);
    await ctx.client.outlineNodes.create({
      documentId: daily.document.id,
      parentNodeId: null,
      contentMarkdown: body,
      checked: null,
      authorType: "human",
    });
    await mobileQueryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
    useAppStore.getState().bumpWebRefresh();
    ctx.showToast({ message: ctx.t("mobile.capture.savedDailyToast"), tone: "success" });
  } catch (error) {
    if (isLikelyNetworkError(error)) {
      await enqueue();
    } else {
      throw error;
    }
  }
}

async function submitInboxCapture(ctx: {
  readonly cleanContent: string;
  readonly cleanUrl: string;
  readonly rawTitle: string;
  readonly tags: readonly string[];
  readonly defaultSpaceId: SpaceId | undefined;
  readonly workspaceId: WorkspaceId;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
}): Promise<boolean> {
  let targetSpace = ctx.defaultSpaceId;
  if (!targetSpace && ctx.client && ctx.isOnline) {
    const freshSpaces = await ctx.client.spaces.list({ includeArchived: false }).catch(() => []);
    targetSpace = resolveDefaultCaptureSpaceId(undefined, selectActiveSpaces(freshSpaces));
  }

  const safeUrl = isStrictHttpUrl(ctx.cleanUrl) ? ctx.cleanUrl : "";
  const computedTitle = deriveCaptureTitle(
    ctx.rawTitle,
    ctx.cleanContent,
    ctx.t("dialogs.defaultCaptureTitle"),
  );
  const enqueue = async () => {
    await captureOfflineNote({
      target: "inbox",
      clientId: "cli_mobile_capture",
      workspaceId: ctx.workspaceId,
      spaceId: targetSpace ?? asSpaceId("spc_inbox"),
      kind: "clip",
      title: computedTitle,
      contentMarkdown: ctx.cleanContent,
      tags: [...ctx.tags],
      ...(safeUrl ? { sourceUrl: safeUrl } : {}),
    });
    useAppStore.getState().bumpWebRefresh();
    ctx.showToast({ message: ctx.t("mobile.offline.queuedWriteToast"), tone: "warning" });
  };

  if (ctx.client && ctx.isOnline && targetSpace) {
    try {
      await ctx.client.documents.create({
        spaceId: targetSpace,
        kind: "clip",
        title: computedTitle,
        contentMarkdown: ctx.cleanContent,
        tags: [...ctx.tags],
        ...(safeUrl ? { sourceUrl: safeUrl } : {}),
      });
      await mobileQueryClient.invalidateQueries({ queryKey: ["inkade", "documents"] });
      await mobileQueryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      useAppStore.getState().bumpWebRefresh();
      ctx.showToast({ message: ctx.t("mobile.capture.savedInboxToast"), tone: "success" });
      return true;
    } catch (error) {
      if (isLikelyNetworkError(error)) {
        await enqueue();
        return true;
      }
      throw error;
    }
  }

  if (ctx.client && ctx.isOnline && !targetSpace) {
    ctx.showToast({ message: ctx.t("scope.noSpaces"), tone: "error" });
    return false;
  }

  await enqueue();
  return true;
}

export function useCaptureSubmission(params: CaptureIncomingParams) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const paramsKey = `${params.target ?? ""}\0${params.url ?? ""}\0${params.text ?? ""}\0${params.title ?? ""}\0${params.spaceId ?? ""}`;
  const parsedIncoming = useMemo(
    () => parseCaptureIncomingParams(params),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paramsKey],
  );

  const [form, setForm] = useState<CaptureFormState>(() => ({
    target: parsedIncoming.target,
    content: parsedIncoming.content,
    url: parsedIncoming.url,
    title: parsedIncoming.title,
    tagsRaw: "",
  }));
  const [clipboardUrl, setClipboardUrl] = useState<string | null>(parsedIncoming.detectedUrl);
  const [selectedSpaceId, setSelectedSpaceId] = useState<SpaceId | undefined>(() =>
    parsedIncoming.spaceId ? asSpaceId(parsedIncoming.spaceId) : undefined,
  );
  const [submitting, setSubmitting] = useState(false);
  const lastParamsKeyRef = useRef(paramsKey);

  useEffect(() => {
    if (lastParamsKeyRef.current === paramsKey) return;
    lastParamsKeyRef.current = paramsKey;
    setForm((prev) => ({
      ...prev,
      target: parsedIncoming.target,
      content: parsedIncoming.content,
      url: parsedIncoming.url,
      title: parsedIncoming.title,
    }));
    if (parsedIncoming.detectedUrl) {
      setClipboardUrl(parsedIncoming.detectedUrl);
    }
    if (parsedIncoming.spaceId) {
      setSelectedSpaceId(asSpaceId(parsedIncoming.spaceId));
    }
  }, [paramsKey, parsedIncoming]);

  useEffect(() => {
    if (parsedIncoming.detectedUrl) return;
    let active = true;
    void Clipboard.getStringAsync()
      .then((raw) => {
        if (!active) return;
        const clean = raw.trim();
        if (isStrictHttpUrl(clean)) {
          setClipboardUrl(clean);
        }
      })
      .catch(() => { /* initial shared payload hydration is optional on startup */ });
    return () => {
      active = false;
    };
  }, [parsedIncoming.detectedUrl]);

  const whoami = connection.status === "connected" ? connection.whoami : null;
  const spacesQuery = useQuery({
    queryKey: inkadeQueryKeys.spaces(false),
    queryFn: () => (client ? client.spaces.list({ includeArchived: false }) : Promise.resolve([])),
    enabled: client !== null,
  });

  const visibleSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? whoami?.visibleSpaces ?? []),
    [spacesQuery.data, whoami?.visibleSpaces],
  );
  const defaultSpaceId = useMemo(
    () => resolveDefaultCaptureSpaceId(selectedSpaceId, visibleSpaces),
    [selectedSpaceId, visibleSpaces],
  );

  const setField = useCallback(
    <K extends keyof CaptureFormState>(field: K, value: CaptureFormState[K]) => {
      setForm((prev) => ({ ...prev, [field]: value }));
    },
    [],
  );

  const selectTarget = useCallback(
    (nextTarget: CaptureTarget) => {
      void triggerSelectionHaptic(hapticsEnabled);
      setField("target", nextTarget);
    },
    [hapticsEnabled, setField],
  );

  const applyClipboardUrl = useCallback(() => {
    if (!clipboardUrl) return;
    setForm((prev) => ({ ...prev, target: "clip", url: clipboardUrl }));
  }, [clipboardUrl]);

  const handleSubmit = useCallback(async () => {
    if (submitting || connection.status !== "connected") return;
    const cleanContent = form.content.trim();
    const cleanUrl = form.url.trim();
    const tags = parseTagListInput(form.tagsRaw);
    const workspaceId = whoami?.workspaceId ?? asWorkspaceId("ws_default");

    if (form.target !== "clip" && !cleanContent) {
      showToast({ message: t("mobile.capture.emptyError"), tone: "warning" });
      return;
    }

    setSubmitting(true);
    try {
      if (form.target === "clip") {
        const done = await submitClipCapture({
          cleanUrl,
          rawTitle: form.title,
          tags,
          spaceId: defaultSpaceId,
          client,
          isOnline,
          hapticsEnabled,
          showToast,
          t,
        });
        if (done) dismissCaptureScreen();
        return;
      }

      if (form.target === "daily") {
        await submitDailyCapture({
          cleanContent,
          tags,
          workspaceId,
          client,
          isOnline,
          showToast,
          t,
        });
      } else {
        const ok = await submitInboxCapture({
          cleanContent,
          cleanUrl,
          rawTitle: form.title,
          tags,
          defaultSpaceId,
          workspaceId,
          client,
          isOnline,
          showToast,
          t,
        });
        if (!ok) return;
      }
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      dismissCaptureScreen();
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setSubmitting(false);
    }
  }, [client, connection.status, defaultSpaceId, form, hapticsEnabled, isOnline, showToast, submitting, t, whoami?.workspaceId]);

  return {
    form,
    setField,
    selectTarget,
    clipboardUrl,
    applyClipboardUrl,
    visibleSpaces,
    defaultSpaceId,
    setSelectedSpaceId,
    submitting,
    hasIncomingUrl: Boolean(parsedIncoming.url),
    hasIncomingText: Boolean(parsedIncoming.content),
    handleSubmit,
  };
}
