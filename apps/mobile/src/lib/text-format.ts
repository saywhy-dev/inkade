import { InkadeApiError } from "@inkade/sdk";

export interface CaptureIncomingParams {
  readonly target?: string | undefined;
  readonly url?: string | undefined;
  readonly text?: string | undefined;
  readonly title?: string | undefined;
}

export interface ParsedCaptureParams {
  readonly target: "daily" | "inbox" | "clip";
  readonly content: string;
  readonly url: string;
  readonly title: string;
  readonly detectedUrl: string | null;
}

function extractFirstHttpUrl(raw: string): string | null {
  const match = raw.match(/https?:\/\/[^\s<>"'`]+/i);
  if (!match?.[0]) return null;
  return match[0].replace(/[),.;!?]+$/, "");
}

/**
 * Normalizes deep-link and Android `ACTION_SEND` share params for the Capture modal while
 * keeping both `text` and `url` intact when shared together.
 */
export function parseCaptureIncomingParams(params: CaptureIncomingParams): ParsedCaptureParams {
  const rawUrl = (params.url ?? "").trim();
  const rawText = (params.text ?? "").trim();
  const rawTitle = (params.title ?? "").trim();
  const inlineUrl = rawUrl || extractFirstHttpUrl(rawText) || "";
  const hasEffectiveUrl = /^https?:\/\/\S+$/i.test(inlineUrl);
  const isPureUrlText = Boolean(hasEffectiveUrl && rawText === inlineUrl);

  const explicitTarget =
    params.target === "daily" || params.target === "inbox" || params.target === "clip"
      ? params.target
      : null;

  if (explicitTarget) {
    return {
      target: explicitTarget,
      content: explicitTarget === "clip" && isPureUrlText ? "" : rawText,
      url: hasEffectiveUrl ? inlineUrl : rawUrl,
      title: rawTitle,
      detectedUrl: hasEffectiveUrl ? inlineUrl : null,
    };
  }

  if (hasEffectiveUrl && (!rawText || isPureUrlText)) {
    return {
      target: "clip",
      content: "",
      url: inlineUrl,
      title: rawTitle,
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
      detectedUrl: inlineUrl,
    };
  }

  return {
    target: "daily",
    content: rawText,
    url: "",
    title: rawTitle,
    detectedUrl: null,
  };
}

/**
 * Returns true when an error indicates transport / server reachability failure rather than an
 * explicit HTTP rejection from the Inkade API server.
 */
export function isLikelyNetworkError(error: unknown): boolean {
  if (error instanceof InkadeApiError) return false;
  if (error instanceof TypeError) return true;
  if (error instanceof Error) {
    return /network|fetch|timed?\s*out|abort|connect|econnrefused|offline|socket|failed to load/i.test(
      error.message,
    );
  }
  return false;
}
