"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button } from "@inkade/ui";
import { DownloadIcon, MaximizeIcon } from "@inkade/ui/icons";
import React, { useRef, useState } from "react";
import {
  exportMermaidSvg,
  MermaidZoomDialog,
  useMermaidDiagramSvg,
  useMermaidSvgAutoFit,
} from "../../core/MermaidZoomView.tsx";
import { useViewportDeferred } from "../../core/viewport-deferred.ts";

export interface MermaidBlockProps {
  readonly chart: string;
  readonly theme: "light" | "dark";
}

export const MermaidBlock = React.memo(function MermaidBlock({
  chart,
  theme,
}: MermaidBlockProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [zoomOpen, setZoomOpen] = useState(false);
  const svgContainerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  // Diagrams are expensive (layout + sanitize). Defer every diagram outside the first viewport.
  const nearViewport = useViewportDeferred(hostRef, { rootMargin: "500px 0px" });
  const { safeSvg, error } = useMermaidDiagramSvg({
    chart,
    theme,
    enabled: nearViewport,
    errorFallback: t("reader.mermaidRenderFailed"),
  });
  useMermaidSvgAutoFit(svgContainerRef, safeSvg, !error && Boolean(safeSvg));

  if (error || !safeSvg) {
    return (
      <div className="relative" data-mermaid-deferred={nearViewport ? undefined : "true"} ref={hostRef}>
      <div className="my-4 overflow-hidden rounded-[var(--radius-panel)] border border-border/80 bg-code text-code-foreground">
        <div className="flex items-center justify-between border-b border-[var(--inkade-divider)] bg-muted/40 px-3 py-1.5 text-xs text-foreground/80">
          <span className="font-mono font-medium text-foreground/80">{t("reader.mermaidLabel")}</span>
          {error && <span className="text-destructive-text">{error}</span>}
        </div>
        <pre className="m-0 border-0 bg-transparent p-3.5 text-xs">{chart}</pre>
      </div>
      </div>
    );
  }

  return (
    <div className="relative" data-mermaid-deferred={nearViewport ? undefined : "true"} ref={hostRef}>
      <div
        className="group relative my-5 overflow-hidden rounded-[var(--radius-panel)] border border-border/80 bg-card"
        data-mermaid-card="reader"
      >
        <div
          className="flex items-center justify-between border-b border-[var(--inkade-divider)] bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
          data-mermaid-header="true"
        >
          <Badge data-mermaid-badge="true" size="sm" variant="outline">
            {t("reader.mermaidLabel")}
          </Badge>
          <div className="flex items-center gap-1" data-mermaid-actions="true">
            <Button
              data-mermaid-export="true"
              onClick={() => exportMermaidSvg(safeSvg)}
              size="xs"
              variant="ghost"
            >
              <DownloadIcon />
              {t("reader.exportSvg")}
            </Button>
            <Button
              aria-label={t("reader.zoomDiagram")}
              data-mermaid-zoom="true"
              onClick={() => setZoomOpen(true)}
              size="icon-xs"
              variant="ghost"
            >
              <MaximizeIcon />
            </Button>
          </div>
        </div>
        <div
          className="w-full overflow-x-auto p-4 [&_svg]:mx-auto [&_svg]:block [&_svg]:h-auto [&_svg]:max-h-[480px] [&_svg]:max-w-full"
          dangerouslySetInnerHTML={{ __html: safeSvg }}
          data-mermaid-canvas="true"
          ref={svgContainerRef}
        />
      </div>

      <MermaidZoomDialog
        allowPngExport
        onOpenChange={setZoomOpen}
        open={zoomOpen}
        safeSvg={safeSvg}
        theme={theme}
      />
    </div>
  );
});
