import {
  extractCaptureSourceMeta,
  extractSourceDomain,
  isMobileCaptureSource,
  isSafeCaptureOriginUrl,
  resolveCaptureOriginGroup,
  type CaptureOriginGroup,
  type CaptureSource,
  type DocumentSummary,
} from "@inkade/core";

const CAPTURE_SOURCE_LABEL_KEYS = {
  mobile_quick: "inbox.captureSourceMobileQuick",
  mobile_share: "inbox.captureSourceMobileShare",
  mobile_voice: "inbox.captureSourceMobileVoice",
  mobile_photo: "inbox.captureSourceMobilePhoto",
  mobile_file: "inbox.captureSourceMobileFile",
  web_clipper: "inbox.captureSourceWebClipper",
  web_quick: "inbox.captureSourceWebQuick",
  desktop_quick: "inbox.captureSourceDesktopQuick",
  rss: "inbox.captureSourceRss",
  webhook: "inbox.captureSourceWebhook",
} as const satisfies Record<CaptureSource, string>;

export const CAPTURE_ORIGIN_GROUP_LABEL_KEYS = {
  mobile: "inbox.originMobile",
  web: "inbox.originWeb",
  desktop: "inbox.originDesktop",
  automated: "inbox.originAutomated",
} as const satisfies Record<CaptureOriginGroup, string>;

export interface InboxCaptureProvenance {
  readonly source: CaptureSource;
  readonly originGroup: CaptureOriginGroup;
  readonly isMobile: boolean;
  readonly labelKey: (typeof CAPTURE_SOURCE_LABEL_KEYS)[CaptureSource];
  readonly originUrl: string | null;
  readonly originDomain: string | null;
  readonly captureClient: string | null;
}

export function resolveSafeDocOriginUrl(
  doc: Pick<DocumentSummary, "sourceMeta" | "sourceUrl">,
): string | null {
  const direct = typeof doc.sourceUrl === "string" ? doc.sourceUrl.trim() : "";
  if (direct && isSafeCaptureOriginUrl(direct)) {
    return direct;
  }
  const meta = extractCaptureSourceMeta(doc.sourceMeta, doc.sourceUrl);
  if (meta?.captureOriginUrl && isSafeCaptureOriginUrl(meta.captureOriginUrl)) {
    return meta.captureOriginUrl;
  }
  return null;
}

export function resolveInboxCaptureProvenance(
  doc: Pick<DocumentSummary, "sourceMeta" | "sourceUrl">,
): InboxCaptureProvenance | null {
  const meta = extractCaptureSourceMeta(doc.sourceMeta, doc.sourceUrl);
  if (!meta) return null;
  const originUrl = resolveSafeDocOriginUrl(doc);
  return {
    source: meta.captureSource,
    originGroup: resolveCaptureOriginGroup(meta.captureSource),
    isMobile: isMobileCaptureSource(meta.captureSource),
    labelKey: CAPTURE_SOURCE_LABEL_KEYS[meta.captureSource],
    originUrl,
    originDomain: originUrl ? extractSourceDomain(originUrl) : null,
    captureClient: meta.captureClient ?? null,
  };
}
