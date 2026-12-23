"use client";
import type { EffectiveTheme } from "@inkade/core/pure";

import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn } from "@inkade/ui";
import { DownloadIcon, MaximizeIcon } from "@inkade/ui/icons";
import React, { useRef, useState } from "react";
import {
  MERMAID_BLOCK_MIN_HEIGHT_CLASS,
  MERMAID_BLOCK_OUTER_MARGIN_CLASS,
  MERMAID_DEFERRED_ROOT_MARGIN,
} from "../../core/block-geometry.ts";
import {
  exportMermaidSvg,
  MermaidZoomDialog,
  useMermaidDiagramSvg,
  useMermaidSvgAutoFit,
} from "../../core/MermaidZoomView.tsx";
import { useViewportDeferred } from "../../core/viewport-deferred.ts";

export interface MermaidBlockProps {
  readonly chart: string;
  readonly theme: EffectiveTheme;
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
  const nearViewport = useViewportDeferred(hostRef, { rootMargin: MERMAID_DEFERRED_ROOT_MARGIN });
  const { safeSvg, error } = useMermaidDiagramSvg({
    chart,
    theme,
    probeRef: hostRef,
    enabled: nearViewport,
    errorFallback: t("reader.mermaidRenderFailed"),
  });
  useMermaidSvgAutoFit(svgContainerRef, safeSvg, !error && Boolean(safeSvg));

  if (error || !safeSvg) {
    return (
      <div className="relative" data-mermaid-deferred={nearViewport ? undefined : "true"} ref={hostRef}>
      <div className={cn("overflow-hidden rounded-[var(--radius-panel)] border border-border/80 bg-code text-code-foreground", MERMAID_BLOCK_OUTER_MARGIN_CLASS)}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--inkade-divider)] bg-muted/40 px-3 py-1.5 text-xs text-foreground/80">
          <span className="shrink-0 font-mono font-medium text-foreground/80">{t("reader.mermaidLabel")}</span>
          {error && <span className="min-w-0 break-words text-destructive-text">{error}</span>}
        </div>
        <pre className={cn("m-0 border-0 bg-transparent p-3.5 text-xs", !error && MERMAID_BLOCK_MIN_HEIGHT_CLASS)}>{chart}</pre>
      </div>
      </div>
    );
  }

  return (
    <div className="relative" data-mermaid-deferred={nearViewport ? undefined : "true"} ref={hostRef}>
      <div
        className={cn("group relative overflow-hidden rounded-[var(--radius-panel)] border border-border/80 bg-card", MERMAID_BLOCK_OUTER_MARGIN_CLASS)}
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
        probeRef={hostRef}
        safeSvg={safeSvg}
        theme={theme}
      />
    </div>
  );
});
