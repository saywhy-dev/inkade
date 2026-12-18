import {
  asSpaceId,
  buildOutlineBatchOpsFromMarkdown,
  formatLocalIsoDate,
  normalizeControlledSourceMetaRecord,
  type DocumentId,
  type DocumentKind,
  type IngestClipUrlInput,
  type MobileCaptureSource,
  type SpaceId,
  type TaskId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import type {
  LocalFirstCreateDocumentInput,
  LocalFirstCreateTaskInput,
  LocalFirstDailyAppendInput,
  LocalFirstOutlineBatchInput,
  LocalFirstOutlineBatchResult,
} from "@inkade/sdk/react";
import { router } from "expo-router";
import { refreshPendingMutationCount } from "../api/client.ts";
import { resolveCaptureDocumentKind } from "../lib/capture-intent.ts";
import { navigateBackOrFallback } from "../navigation/mobile-navigation.ts";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { isStrictHttpUrl } from "../lib/url.ts";
import {
  deriveCaptureTitle,
  resolveDefaultCaptureSpaceId,
  selectActiveSpaces,
} from "../lib/view-models.ts";
import {
  buildMobileCaptureSourceMeta,
  resolveMobileCaptureMetadata,
} from "./capture-source-meta.ts";
import { useAppStore } from "../store/app-store.ts";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];
type ShowToastFn = ReturnType<typeof useAppStore.getState>["showToast"];

export type CaptureDocumentToastKey =
  | "mobile.capture.savedInboxToast"
  | "mobile.capture.createdArticleToast"
  | "mobile.capture.createdOutlineToast";

export interface DocumentCaptureResult {
  readonly ok: boolean;
  readonly documentId?: DocumentId | undefined;
}

export interface TaskCaptureResult {
  readonly ok: boolean;
  readonly taskId?: TaskId | undefined;
}

export interface TaskCaptureFields {
  readonly title: string;
  readonly descriptionMarkdown: string;
}

export function dismissCaptureScreen(): void {
  navigateBackOrFallback(router, "/(tabs)/daily");
}

async function syncPendingBadgeSafe(): Promise<void> {
  try {
    await refreshPendingMutationCount();
  } catch (error) {
    console.warn("[mobile-capture] failed to refresh pending mutation count", error);
  }
}

async function resolveCaptureTargetSpaceId(ctx: {
  readonly defaultSpaceId: SpaceId | undefined;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
}): Promise<SpaceId | undefined> {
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
    return undefined;
  }
  return targetSpace;
}

export function resolveTaskCaptureFields(
  rawTitle: string,
  cleanContent: string,
): TaskCaptureFields {
  const explicitTitle = rawTitle.trim();
  const lines = cleanContent.split(/\r?\n/);
  const firstLine = (lines[0] ?? "").replace(/^#+\s*/, "").replace(/^- \[[ xX]\]\s*/, "").trim();
  const fallbackTitle = firstLine.slice(0, 120);
  const title = explicitTitle || fallbackTitle;
  const descriptionMarkdown = explicitTitle ? cleanContent.trim() : lines.slice(1).join("\n").trim();
  return { title, descriptionMarkdown };
}

export async function executeClipCapture(ctx: {
  readonly cleanUrl: string;
  readonly rawTitle: string;
  readonly tags: readonly string[];
  readonly spaceId: SpaceId | undefined;
  readonly isShareCapture?: boolean | undefined;
  readonly captureSource?: MobileCaptureSource | undefined;
  readonly captureClient?: string | undefined;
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
  const provenance = resolveMobileCaptureMetadata({
    isShareCapture: ctx.isShareCapture,
    forceSource: ctx.captureSource,
    rawOriginUrl: ctx.cleanUrl,
    captureClient: ctx.captureClient,
  });
  const res = await ctx.ingestUrl({
    url: ctx.cleanUrl,
    ...(ctx.spaceId ? { spaceId: ctx.spaceId } : {}),
    ...(cleanTitle ? { title: cleanTitle } : {}),
    tags: [...ctx.tags],
    mirrorImages: true,
    saveHtmlSnapshot: true,
    captureSource: provenance.captureSource,
    ...(provenance.captureOriginUrl ? { captureOriginUrl: provenance.captureOriginUrl } : {}),
    ...(provenance.captureClient ? { captureClient: provenance.captureClient } : {}),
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

/**
 * Creates a first-class document with the caller-resolved kind (`article` / `outline` / inbox clip)
 * through local-first document creation. Article and outline captures never fall back to the clip
 * kind; the returned id drives `/doc/[docId]?mode=edit` navigation.
 */
export async function executeDocumentCapture(ctx: {
  readonly kind: DocumentKind;
  readonly toastKey: CaptureDocumentToastKey;
  readonly cleanContent: string;
  readonly rawTitle: string;
  readonly tags: readonly string[];
  readonly sourceUrl?: string | undefined;
  readonly sourceMeta?: Readonly<Record<string, unknown>> | undefined;
  readonly isShareCapture?: boolean | undefined;
  readonly hasPhotoAttachments?: boolean | undefined;
  readonly captureClient?: string | undefined;
  readonly defaultSpaceId: SpaceId | undefined;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
  readonly createDocument: (
    vars: LocalFirstCreateDocumentInput,
  ) => Promise<{ readonly document: { readonly id: DocumentId } }>;
  readonly createOutlineBatch?:
    | ((vars: LocalFirstOutlineBatchInput) => Promise<LocalFirstOutlineBatchResult>)
    | undefined;
}): Promise<DocumentCaptureResult> {
  if (!ctx.cleanContent.trim()) {
    ctx.showToast({ message: ctx.t("mobile.capture.emptyError"), tone: "warning" });
    return { ok: false };
  }

  const targetSpace = await resolveCaptureTargetSpaceId(ctx);
  if (ctx.client && ctx.isOnline && !targetSpace) {
    return { ok: false };
  }

  const computedTitle = deriveCaptureTitle(
    ctx.rawTitle,
    ctx.cleanContent,
    ctx.t("dialogs.defaultCaptureTitle"),
  );
  const safeSourceUrl =
    typeof ctx.sourceUrl === "string" && isStrictHttpUrl(ctx.sourceUrl.trim())
      ? ctx.sourceUrl.trim()
      : "";
  const resolvedSourceMeta = ctx.sourceMeta
    ? (normalizeControlledSourceMetaRecord(ctx.sourceMeta) ?? undefined)
    : buildMobileCaptureSourceMeta({
        isShareCapture: ctx.isShareCapture,
        hasPhotoAttachments: ctx.hasPhotoAttachments,
        rawOriginUrl: safeSourceUrl || undefined,
        captureClient: ctx.captureClient,
      });
  const res = await ctx.createDocument({
    spaceId: targetSpace ?? asSpaceId("spc_inbox"),
    kind: ctx.kind,
    title: computedTitle,
    contentMarkdown: ctx.cleanContent,
    tags: [...ctx.tags],
    ...(safeSourceUrl ? { sourceUrl: safeSourceUrl } : {}),
    ...(resolvedSourceMeta ? { sourceMeta: resolvedSourceMeta } : {}),
  });
  if (ctx.kind === "outline" && ctx.createOutlineBatch) {
    const outlineOps = buildOutlineBatchOpsFromMarkdown(ctx.cleanContent, {
      tempIdPrefix: "cap_nod_",
    });
    if (outlineOps.length > 0) {
      await ctx.createOutlineBatch({
        documentId: res.document.id,
        operations: outlineOps,
      });
    }
  }
  await syncPendingBadgeSafe();
  useAppStore.getState().bumpWebRefresh();
  ctx.showToast({
    message: ctx.isOnline ? ctx.t(ctx.toastKey) : ctx.t("mobile.offline.queuedWriteToast"),
    tone: ctx.isOnline ? "success" : "warning",
  });
  return { ok: true, documentId: res.document.id };
}

export async function executeInboxCapture(ctx: {
  readonly cleanContent: string;
  readonly cleanUrl: string;
  readonly rawTitle: string;
  readonly tags: readonly string[];
  readonly sourceMeta?: Readonly<Record<string, unknown>> | undefined;
  readonly isShareCapture?: boolean | undefined;
  readonly hasPhotoAttachments?: boolean | undefined;
  readonly captureClient?: string | undefined;
  readonly defaultSpaceId: SpaceId | undefined;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
  readonly createDocument: (
    vars: LocalFirstCreateDocumentInput,
  ) => Promise<{ readonly document: { readonly id: DocumentId } }>;
}): Promise<boolean> {
  const safeUrl = isStrictHttpUrl(ctx.cleanUrl) ? ctx.cleanUrl : "";
  const result = await executeDocumentCapture({
    kind: resolveCaptureDocumentKind("note"),
    toastKey: "mobile.capture.savedInboxToast",
    cleanContent: ctx.cleanContent,
    rawTitle: ctx.rawTitle,
    tags: ctx.tags,
    ...(safeUrl ? { sourceUrl: safeUrl } : {}),
    ...(ctx.sourceMeta ? { sourceMeta: ctx.sourceMeta } : {}),
    isShareCapture: ctx.isShareCapture,
    hasPhotoAttachments: ctx.hasPhotoAttachments,
    captureClient: ctx.captureClient,
    defaultSpaceId: ctx.defaultSpaceId,
    client: ctx.client,
    isOnline: ctx.isOnline,
    showToast: ctx.showToast,
    t: ctx.t,
    createDocument: ctx.createDocument,
  });
  return result.ok;
}

export async function executeTaskCapture(ctx: {
  readonly cleanContent: string;
  readonly rawTitle: string;
  readonly tags: readonly string[];
  readonly defaultSpaceId: SpaceId | undefined;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
  readonly createTask: (
    vars: LocalFirstCreateTaskInput,
  ) => Promise<{ readonly task: { readonly id: TaskId } | null }>;
}): Promise<TaskCaptureResult> {
  if (!ctx.cleanContent.trim()) {
    ctx.showToast({ message: ctx.t("mobile.capture.emptyError"), tone: "warning" });
    return { ok: false };
  }

  const fields = resolveTaskCaptureFields(ctx.rawTitle, ctx.cleanContent);
  if (!fields.title.trim()) {
    ctx.showToast({ message: ctx.t("mobile.capture.emptyError"), tone: "warning" });
    return { ok: false };
  }

  const targetSpace = await resolveCaptureTargetSpaceId(ctx);
  if (ctx.client && ctx.isOnline && !targetSpace) {
    return { ok: false };
  }

  const res = await ctx.createTask({
    input: {
      spaceId: targetSpace ?? asSpaceId("spc_inbox"),
      title: fields.title,
      descriptionMarkdown: fields.descriptionMarkdown,
      tags: [...ctx.tags],
      parseQuickSyntax: false,
    },
  });
  await syncPendingBadgeSafe();
  useAppStore.getState().bumpWebRefresh();
  ctx.showToast({
    message: ctx.isOnline
      ? ctx.t("mobile.capture.createdTaskToast")
      : ctx.t("mobile.offline.queuedWriteToast"),
    tone: ctx.isOnline ? "success" : "warning",
  });
  return {
    ok: true,
    ...(res.task ? { taskId: res.task.id } : {}),
  };
}
