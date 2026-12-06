import { isEnumValue, MOBILE_CAPTURE_TARGETS, type MobileCaptureTarget } from "@inkade/core";
import { isStrictHttpUrl } from "./url.ts";

export const CAPTURE_TARGETS = MOBILE_CAPTURE_TARGETS;
export type CaptureTarget = MobileCaptureTarget;

export function isCaptureTarget(value: unknown): value is CaptureTarget {
  return isEnumValue(CAPTURE_TARGETS, value);
}

export interface CaptureIncomingParams {
  readonly target?: string | undefined;
  readonly url?: string | undefined;
  readonly text?: string | undefined;
  readonly title?: string | undefined;
  readonly spaceId?: string | undefined;
}

export interface ParsedCaptureParams {
  readonly target: CaptureTarget;
  readonly content: string;
  readonly url: string;
  readonly title: string;
  readonly spaceId?: string | undefined;
  readonly detectedUrl: string | null;
}

export function extractFirstHttpUrl(raw: string): string | null {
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
}): string {
  const sp = new URLSearchParams();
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
      content: explicitTarget === "clip" && isPureUrlText ? "" : rawText,
      url: hasEffectiveUrl ? inlineUrl : rawUrl,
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
