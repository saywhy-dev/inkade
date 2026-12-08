import {
  asSpaceId,
  formatLocalIsoDate,
  type IngestClipUrlInput,
  type SpaceId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import type {
  LocalFirstCreateDocumentInput,
  LocalFirstDailyAppendInput,
} from "@inkade/sdk/react";
import { router } from "expo-router";
import { refreshPendingMutationCount } from "../api/client.ts";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { isStrictHttpUrl } from "../lib/url.ts";
import {
  deriveCaptureTitle,
  resolveDefaultCaptureSpaceId,
  selectActiveSpaces,
} from "../lib/view-models.ts";
import { useAppStore } from "../store/app-store.ts";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];
type ShowToastFn = ReturnType<typeof useAppStore.getState>["showToast"];

export function dismissCaptureScreen(): void {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace("/(tabs)/daily");
  }
}

async function syncPendingBadgeSafe(): Promise<void> {
  try {
    await refreshPendingMutationCount();
  } catch (error) {
    console.warn("[mobile-capture] failed to refresh pending mutation count", error);
  }
}

export async function executeClipCapture(ctx: {
  readonly cleanUrl: string;
  readonly rawTitle: string;
  readonly tags: readonly string[];
  readonly spaceId: SpaceId | undefined;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
  readonly ingestUrl: (input: IngestClipUrlInput) => Promise<{
    readonly document: { readonly title: string };
    readonly mirroredImages: number;
  }>;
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
  const res = await ctx.ingestUrl({
    url: ctx.cleanUrl,
    ...(ctx.spaceId ? { spaceId: ctx.spaceId } : {}),
    ...(cleanTitle ? { title: cleanTitle } : {}),
    tags: [...ctx.tags],
    mirrorImages: true,
    saveHtmlSnapshot: true,
  });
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

export async function executeDailyCapture(ctx: {
  readonly cleanContent: string;
  readonly tags: readonly string[];
  readonly isOnline: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
  readonly dailyAppend: (vars: LocalFirstDailyAppendInput) => Promise<unknown>;
}): Promise<void> {
  const today = formatLocalIsoDate(new Date());
  const tagSuffix = ctx.tags.length > 0 ? ` ${ctx.tags.map((tg) => `#${tg}`).join(" ")}` : "";
  const body = `${ctx.cleanContent}${tagSuffix}`;
  await ctx.dailyAppend({
    date: today,
    input: { contentMarkdown: body, checked: null },
  });
  await syncPendingBadgeSafe();
  useAppStore.getState().bumpWebRefresh();
  ctx.showToast({
    message: ctx.isOnline
      ? ctx.t("mobile.capture.savedDailyToast")
      : ctx.t("mobile.offline.queuedWriteToast"),
    tone: ctx.isOnline ? "success" : "warning",
  });
}

export async function executeInboxCapture(ctx: {
  readonly cleanContent: string;
  readonly cleanUrl: string;
  readonly rawTitle: string;
  readonly tags: readonly string[];
  readonly defaultSpaceId: SpaceId | undefined;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
  readonly createDocument: (vars: LocalFirstCreateDocumentInput) => Promise<unknown>;
}): Promise<boolean> {
  let targetSpace = ctx.defaultSpaceId;
  if (!targetSpace && ctx.client && ctx.isOnline) {
    const freshSpaces = await ctx.client.spaces
      .list({ includeArchived: false })
      .catch((error) => {
        console.warn("[mobile-capture] failed to list fallback spaces", error);
        return [];
      });
    targetSpace = resolveDefaultCaptureSpaceId(undefined, selectActiveSpaces(freshSpaces));
  }
  if (ctx.client && ctx.isOnline && !targetSpace) {
    ctx.showToast({ message: ctx.t("scope.noSpaces"), tone: "error" });
    return false;
  }

  const safeUrl = isStrictHttpUrl(ctx.cleanUrl) ? ctx.cleanUrl : "";
  const computedTitle = deriveCaptureTitle(
    ctx.rawTitle,
    ctx.cleanContent,
    ctx.t("dialogs.defaultCaptureTitle"),
  );
  await ctx.createDocument({
    spaceId: targetSpace ?? asSpaceId("spc_inbox"),
    kind: "clip",
    title: computedTitle,
    contentMarkdown: ctx.cleanContent,
    tags: [...ctx.tags],
    ...(safeUrl ? { sourceUrl: safeUrl } : {}),
  });
  await syncPendingBadgeSafe();
  useAppStore.getState().bumpWebRefresh();
  ctx.showToast({
    message: ctx.isOnline
      ? ctx.t("mobile.capture.savedInboxToast")
      : ctx.t("mobile.offline.queuedWriteToast"),
    tone: ctx.isOnline ? "success" : "warning",
  });
  return true;
}
