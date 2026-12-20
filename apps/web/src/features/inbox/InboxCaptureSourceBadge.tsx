import { CAPTURE_SOURCES, type CaptureSource } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge } from "@inkade/ui";
import {
  FileTextIcon,
  GlobeIcon,
  ImageIcon,
  MicrophoneIcon,
  MonitorIcon,
  RssIcon,
  ShareIcon,
  SmartphoneIcon,
  WebhookIcon,
} from "@inkade/ui/icons";
import type React from "react";
import type { InboxCaptureProvenance } from "./inbox-capture-source.ts";

function CaptureSourceGlyph({
  source,
  className = "size-3",
}: {
  readonly source: CaptureSource;
  readonly className?: string | undefined;
}): React.ReactElement {
  switch (source) {
    case CAPTURE_SOURCES.byKey.MobileShare:
      return <ShareIcon className={className} />;
    case CAPTURE_SOURCES.byKey.MobileVoice:
      return <MicrophoneIcon className={className} />;
    case CAPTURE_SOURCES.byKey.MobilePhoto:
      return <ImageIcon className={className} />;
    case CAPTURE_SOURCES.byKey.MobileFile:
      return <FileTextIcon className={className} />;
    case CAPTURE_SOURCES.byKey.MobileQuick:
      return <SmartphoneIcon className={className} />;
    case CAPTURE_SOURCES.byKey.DesktopQuick:
      return <MonitorIcon className={className} />;
    case CAPTURE_SOURCES.byKey.Rss:
      return <RssIcon className={className} />;
    case CAPTURE_SOURCES.byKey.Webhook:
      return <WebhookIcon className={className} />;
    case CAPTURE_SOURCES.byKey.WebClipper:
    case CAPTURE_SOURCES.byKey.WebQuick:
      return <GlobeIcon className={className} />;
  }
}

export function InboxCaptureSourceBadge({
  provenance,
  testId,
}: {
  readonly provenance: Pick<InboxCaptureProvenance, "source" | "isMobile" | "labelKey" | "captureClient">;
  readonly testId: string;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const label = t(provenance.labelKey);
  const title = provenance.captureClient
    ? t("inbox.captureClientLabel", { client: provenance.captureClient })
    : label;

  return (
    <Badge
      className="shrink-0 gap-1"
      data-capture-source={provenance.source}
      data-mobile-capture={provenance.isMobile ? "true" : undefined}
      data-testid={testId}
      size="sm"
      title={title}
      variant={provenance.isMobile ? "secondary" : "outline"}
    >
      <CaptureSourceGlyph source={provenance.source} />
      <span>{label}</span>
    </Badge>
  );
}
