import { isEnumValue, MOBILE_CAPTURE_TARGETS, type MobileCaptureTarget } from "@inkade/core";
import { isStrictHttpUrl } from "./url.ts";

export const CAPTURE_TARGETS = MOBILE_CAPTURE_TARGETS.values;
export type CaptureTarget = MobileCaptureTarget;

export function isCaptureTarget(value: unknown): value is CaptureTarget {
  return isEnumValue(CAPTURE_TARGETS, value);
}

/**
 * Capture-local polymorphic morph modes shown in the composer bar. Kept local to mobile so the
 * shared deep-link capture target contract (`MOBILE_CAPTURE_TARGETS` in `@inkade/core`) stays
 * strictly `daily | inbox | clip` for share intents and native deep links.
 */
export const CAPTURE_MORPH_MODES = ["note", "task", "article", "outline"] as const;
export type CaptureMorphMode = (typeof CAPTURE_MORPH_MODES)[number];

export const CAPTURE_MORPH_LABEL_KEYS = {
  note: "mobile.capture.morphNote",
  task: "mobile.capture.morphTask",
  article: "mobile.capture.morphArticle",
  outline: "mobile.capture.morphOutline",
} as const;

export function isCaptureMorphMode(value: unknown): value is CaptureMorphMode {
  return isEnumValue(CAPTURE_MORPH_MODES, value);
}

export function isCaptureClipUrlMode(mode: CaptureMorphMode, target: CaptureTarget): boolean {
  return mode === "note" && target === MOBILE_CAPTURE_TARGETS.byKey.Clip;
}

/**
 * Maps the capture-local morph mode to the persisted document kind used by local-first document
 * creation. Note/inbox clips keep clip semantics; 长文 and 大纲 create first-class `"article"` /
 * `"outline"` documents instead of hijacking the clip kind.
 */
export function resolveCaptureDocumentKind(
  mode: CaptureMorphMode,
): "article" | "outline" | "clip" {
  if (mode === "article") return "article";
  if (mode === "outline") return "outline";
  return "clip";
}

export const CAPTURE_TARGET_DESCRIPTION_KEYS = {
  daily: "mobile.capture.targetDaily",
  inbox: "mobile.capture.targetInbox",
  clip: "mobile.capture.targetClipUrl",
} as const;

export interface CaptureIncomingParams {
  readonly target?: string | undefined;
  readonly url?: string | undefined;
  readonly text?: string | undefined;
  readonly title?: string | undefined;
  readonly spaceId?: string | undefined;
  readonly shareHandle?: string | undefined;
}

export interface ParsedCaptureParams {
  readonly target: CaptureTarget;
  readonly content: string;
  readonly url: string;
  readonly title: string;
  readonly spaceId?: string | undefined;
  readonly detectedUrl: string | null;
}

function extractFirstHttpUrl(raw: string): string | null {
  const match = raw.match(/https?:\/\/[^\s<>"'`]+/i);
  if (!match?.[0]) return null;
  return match[0].replace(/[),.;!?]+$/, "");
}

/**
 * Formats capture parameters into an Expo Router `/capture` URL path.
 */
export function formatCaptureRoutePath(params: {
  readonly target?: CaptureTarget | undefined;
  readonly url?: string | undefined;
  readonly text?: string | undefined;
  readonly title?: string | undefined;
  readonly spaceId?: string | undefined;
  readonly shareHandle?: string | undefined;
}): string {
  const sp = new URLSearchParams();
  if (params.shareHandle) {
    sp.set("shareHandle", params.shareHandle);
    if (params.target) sp.set("target", params.target);
    if (params.spaceId) sp.set("spaceId", params.spaceId);
    return `/capture?${sp.toString()}`;
  }
  if (params.target) sp.set("target", params.target);
  if (params.url) sp.set("url", params.url);
  if (params.text) sp.set("text", params.text);
  if (params.title) sp.set("title", params.title);
  if (params.spaceId) sp.set("spaceId", params.spaceId);
  const qs = sp.toString();
  return qs ? `/capture?${qs}` : "/capture";
}

/**
 * Normalizes deep-link and Android `ACTION_SEND` share params for the Capture modal while
 * keeping both `text` and `url` intact when shared together.
 */
export function parseCaptureIncomingParams(params: CaptureIncomingParams): ParsedCaptureParams {
  const rawUrl = (params.url ?? "").trim();
  const rawText = (params.text ?? "").trim();
  const rawTitle = (params.title ?? "").trim();
  const rawSpaceId = (params.spaceId ?? "").trim() || undefined;
  const inlineUrl = rawUrl || extractFirstHttpUrl(rawText) || "";
  const hasEffectiveUrl = isStrictHttpUrl(inlineUrl);
  const isPureUrlText = Boolean(hasEffectiveUrl && rawText === inlineUrl);

  const explicitTarget = isCaptureTarget(params.target) ? params.target : null;

  if (explicitTarget) {
    return {
      target: explicitTarget,
      content: explicitTarget === MOBILE_CAPTURE_TARGETS.byKey.Clip && isPureUrlText ? "" : rawText,
      url: hasEffectiveUrl ? inlineUrl : "",
      title: rawTitle,
      ...(rawSpaceId ? { spaceId: rawSpaceId } : {}),
      detectedUrl: hasEffectiveUrl ? inlineUrl : null,
    };
  }

  if (hasEffectiveUrl && (!rawText || isPureUrlText)) {
    return {
      target: "clip",
      content: "",
      url: inlineUrl,
      title: rawTitle,
      ...(rawSpaceId ? { spaceId: rawSpaceId } : {}),
      detectedUrl: inlineUrl,
    };
  }

  if (hasEffectiveUrl && rawText) {
    const combinedContent = rawText.includes(inlineUrl) ? rawText : `${rawText}\n\n${inlineUrl}`;
    return {
      target: "inbox",
      content: combinedContent,
      url: inlineUrl,
      title: rawTitle,
      ...(rawSpaceId ? { spaceId: rawSpaceId } : {}),
      detectedUrl: inlineUrl,
    };
  }

  return {
    target: "daily",
    content: rawText,
    url: "",
    title: rawTitle,
    ...(rawSpaceId ? { spaceId: rawSpaceId } : {}),
    detectedUrl: null,
  };
}
