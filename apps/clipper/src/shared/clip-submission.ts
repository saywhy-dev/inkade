import type { ExtractedArticle } from "@inkade/clipper-core/extractor";
import {
  asSpaceId,
  type ClipperTemplateBehavior,
  type DocumentId,
  type SpaceId,
} from "@inkade/core/clipper-lite";
import {
  CLIPPER_MESSAGES,
  type BgClipPageMessageFields,
} from "./runtime-protocol.ts";
import type { ClipExtractionMode } from "./storage/types.ts";
import { getWebExt } from "./webext.ts";

function trimOptionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

export type BuildClipPayloadInput =
  | {
      readonly kind: "page";
      readonly extracted: ExtractedArticle;
      readonly tabId?: number | undefined;
      readonly spaceId?: SpaceId | string | undefined;
      readonly title?: string | undefined;
      readonly markdownOverride?: string | undefined;
      readonly personalNote?: string | undefined;
      readonly tags?: readonly string[] | undefined;
      readonly properties?: Record<string, unknown> | null | undefined;
      readonly existingDocumentId?: DocumentId | undefined;
      readonly updateMetadataOnly?: boolean | undefined;
      readonly preserveExistingTags?: boolean | undefined;
      readonly mode?: ClipExtractionMode | undefined;
      readonly mirrorImages?: boolean | undefined;
      readonly saveHtmlSnapshot?: boolean | undefined;
      readonly appendToDaily?: boolean | undefined;
      readonly dailyLineOverride?: string | undefined;
      readonly templateBehavior?: ClipperTemplateBehavior | undefined;
    }
  | {
      readonly kind: "article";
      readonly article: ExtractedArticle;
      readonly spaceId?: SpaceId | string | undefined;
      readonly dedupeByUrl?: boolean | undefined;
    };

export interface BuiltPageClipPayload extends BgClipPageMessageFields {
  readonly extracted: ExtractedArticle;
  readonly spaceId?: SpaceId | undefined;
  readonly existingDocumentId?: DocumentId | undefined;
  readonly ingestedDocumentId?: DocumentId | undefined;
  readonly title: string;
}

export type BuiltArticleClipMessage = {
  readonly type: typeof CLIPPER_MESSAGES.uiClipArticle;
  readonly article: ExtractedArticle;
  readonly spaceId?: string | undefined;
  readonly dedupeByUrl?: boolean | undefined;
};

export function buildClipPayload(
  input: Extract<BuildClipPayloadInput, { readonly kind: "page" }>,
): BuiltPageClipPayload;
export function buildClipPayload(
  input: Extract<BuildClipPayloadInput, { readonly kind: "article" }>,
): BuiltArticleClipMessage;
/**
 * Normalizes Popup, SidePanel, and Content Reader/HUD clip inputs into strongly-typed
 * payloads with consistent trimming and optional metadata normalization.
 */
export function buildClipPayload(
  input: BuildClipPayloadInput,
): BuiltPageClipPayload | BuiltArticleClipMessage {
  if (input.kind === "article") {
    const spaceId = trimOptionalText(input.spaceId);
    return {
      type: CLIPPER_MESSAGES.uiClipArticle,
      article: input.article,
      ...(spaceId ? { spaceId } : {}),
      ...(input.dedupeByUrl === undefined ? {} : { dedupeByUrl: input.dedupeByUrl }),
    };
  }

  const trimmedSpaceId = trimOptionalText(input.spaceId);
  return {
    extracted: input.extracted,
    tabId: input.tabId,
    spaceId: trimmedSpaceId ? asSpaceId(trimmedSpaceId) : undefined,
    title: trimOptionalText(input.title) || input.extracted.title,
    markdownOverride: input.markdownOverride,
    personalNote: trimOptionalText(input.personalNote),
    tags: input.tags,
    properties: input.properties,
    existingDocumentId: input.existingDocumentId,
    updateMetadataOnly: input.updateMetadataOnly,
    preserveExistingTags: input.preserveExistingTags,
    mode: input.mode,
    mirrorImages: input.mirrorImages,
    saveHtmlSnapshot: input.saveHtmlSnapshot,
    appendToDaily: input.appendToDaily,
    dailyLineOverride: input.dailyLineOverride,
    templateBehavior: input.templateBehavior,
  };
}

export interface ClipperSubmitAck {
  readonly ok: boolean;
  readonly queued?: boolean | undefined;
  readonly message?: string | undefined;
  readonly openUrl?: string | undefined;
  readonly error?: string | undefined;
  readonly snapshot?: unknown;
}

export interface SubmitClipWithFeedbackOptions<BgRes extends ClipperSubmitAck, DirectRes> {
  readonly message: Record<string, unknown> & { readonly type: string };
  readonly fallbackError: string;
  readonly runDirect?: (() => Promise<DirectRes>) | undefined;
  readonly withOffline?: ((run: () => Promise<void>) => Promise<unknown>) | undefined;
  readonly onBgSuccess?: ((res: BgRes) => void | Promise<void>) | undefined;
  readonly onDirectSuccess?: ((res: DirectRes) => void | Promise<void>) | undefined;
  readonly onError?: ((error: unknown) => void | Promise<void>) | undefined;
}

function isRuntimeChannelDisconnectError(error: unknown): boolean {
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const lower = message.toLowerCase();
  return (
    lower.includes("receiving end does not exist") ||
    lower.includes("could not establish connection") ||
    lower.includes("message port closed") ||
    lower.includes("message channel closed") ||
    lower.includes("extension context invalidated") ||
    lower.includes("disconnected port") ||
    lower.includes("message manager disconnected") ||
    lower.includes("runtime unavailable")
  );
}

/**
 * Shared Clipper submission orchestrator for Popup, SidePanel, and Content Reader/HUD:
 * prefers the background service worker, falls back to direct SDK calls when isolated,
 * integrates offline queue wrapping, and normalizes acknowledgement/error handling.
 */
export async function submitClipWithFeedback<BgRes extends ClipperSubmitAck, DirectRes = never>({
  message,
  fallbackError,
  runDirect,
  withOffline,
  onBgSuccess,
  onDirectSuccess,
  onError,
}: SubmitClipWithFeedbackOptions<BgRes, DirectRes>): Promise<boolean> {
  const execute = async (): Promise<void> => {
    const ext = getWebExt();
    if (ext?.runtime?.sendMessage) {
      let res: BgRes | null | undefined;
      try {
        res = await ext.runtime.sendMessage<BgRes>(message);
      } catch (error) {
        if (!runDirect || !isRuntimeChannelDisconnectError(error)) {
          throw error;
        }
        const directRes = await runDirect();
        await onDirectSuccess?.(directRes);
        return;
      }
      if (res == null) {
        if (!runDirect) {
          throw new Error(fallbackError);
        }
        const directRes = await runDirect();
        await onDirectSuccess?.(directRes);
        return;
      }
      if (!res.ok) throw new Error(res.error || fallbackError);
      await onBgSuccess?.(res);
      return;
    }
    if (!runDirect) {
      throw new Error("Extension runtime unavailable");
    }
    const directRes = await runDirect();
    await onDirectSuccess?.(directRes);
  };

  try {
    if (withOffline) {
      await withOffline(execute);
    } else {
      await execute();
    }
    return true;
  } catch (error) {
    if (!onError) throw error;
    await onError(error);
    return false;
  }
}
