"use client";

import type { ArtifactSandboxTicket } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "@inkade/ui";
import type React from "react";
import { formatArtifactSourceTime } from "./artifact-sandbox-utils.ts";

export function ArtifactSourcesDialog({
  open,
  onOpenChange,
  displayTitle,
  sources,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly displayTitle: string;
  readonly sources: ArtifactSandboxTicket["sources"];
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("inkadeArtifact.sourcesDialogTitle")}</DialogTitle>
          <DialogDescription>{displayTitle}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {sources.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">{t("inkadeArtifact.sourcesEmpty")}</p>
          ) : (
            <ul className="flex flex-col gap-2.5">
              {sources.map((src, index) => {
                const kindLabel =
                  src.kind === "inkade_view"
                    ? t("inkadeArtifact.sourceKindView")
                    : src.kind === "attachment"
                      ? t("inkadeArtifact.sourceKindAttachment")
                      : t("inkadeArtifact.sourceKindDocument");
                const primaryName =
                  src.label ||
                  (src.kind === "attachment"
                    ? src.filename || src.attachmentId
                    : src.kind === "document"
                      ? src.title || src.documentId
                      : src.kind);
                return (
                  <li className="flex flex-col gap-1 rounded-lg border border-border/75 bg-muted/25 px-3 py-2 text-xs" key={`${src.kind}-${index}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground">{primaryName}</span>
                      <Badge variant="outline">{kindLabel}</Badge>
                    </div>
                    {src.refreshedAt ? (
                      <span className="text-[11px] tabular-nums text-muted-foreground" title={src.refreshedAt}>
                        {t("inkadeArtifact.sourceRefreshedAt", { time: formatArtifactSourceTime(src.refreshedAt) })}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </DialogPanel>
      </DialogContent>
    </Dialog>
  );
}

export function ArtifactFullscreenDialog({
  open,
  onOpenChange,
  displayTitle,
  ticket,
  sandboxAttr,
  fullscreenIframeRef,
  onSyncTheme,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly displayTitle: string;
  readonly ticket: ArtifactSandboxTicket | null;
  readonly sandboxAttr: string;
  readonly fullscreenIframeRef: React.RefObject<HTMLIFrameElement | null>;
  readonly onSyncTheme: (win: Window | null | undefined, activeTicket: ArtifactSandboxTicket | null) => void;
}): React.ReactElement {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-6xl">
        <DialogHeader>
          <DialogTitle>{displayTitle}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="p-0" scrollFade={false}>
          {ticket ? (
            <iframe
              className="block h-[76vh] w-full border-0 bg-background"
              onLoad={() => onSyncTheme(fullscreenIframeRef.current?.contentWindow, ticket)}
              ref={fullscreenIframeRef}
              referrerPolicy="no-referrer"
              sandbox={sandboxAttr}
              src={ticket.sandboxUrl}
              title={displayTitle}
            />
          ) : null}
        </DialogPanel>
      </DialogContent>
    </Dialog>
  );
}
