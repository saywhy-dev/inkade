import { invalidateQueryKey } from "../../lib/query-invalidation.ts";
import { formatBytes, type AttachmentRecord, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { Badge, Button, GridDisclosure } from "@inkade/ui";
import { DownloadIcon, PaperclipIcon, UploadIcon } from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useRef, useState } from "react";
import { useResolvedAttachmentUrl } from "../../lib/attachment-resolver.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useWebSyncActions } from "../sync/index.ts";
import { buildAttachmentDownloadUrl } from "./inspector/helpers.ts";

export interface DocumentAttachmentsPillProps {
  readonly count: number;
  readonly open: boolean;
  readonly onToggle: () => void;
}

export function DocumentHeroAttachmentsPill({
  count,
  open,
  onToggle,
}: DocumentAttachmentsPillProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (count <= 0) return null;

  return (
    <Button
      aria-expanded={open}
      aria-label={`${t("document.attachmentsPillAria")} ${count}`}
      className="h-6 rounded-[var(--nest-radius,var(--pill-radius))] px-2 text-xs text-foreground/85"
      data-testid="doc-hero-attachments-pill"
      onClick={onToggle}
      size="xs"
      title={t("document.attachmentsTrayTitle")}
      type="button"
      variant="secondary"
    >
      <PaperclipIcon className="size-3 text-muted-foreground" />
      <span className="font-mono tabular-nums">{count}</span>
    </Button>
  );
}

function HeroAttachmentItemRow({
  att,
  attachmentBaseUrl,
  trayOpen,
  onDownload,
}: {
  readonly att: AttachmentRecord;
  readonly attachmentBaseUrl: string;
  readonly trayOpen: boolean;
  readonly onDownload?: ((e: React.MouseEvent<HTMLAnchorElement>, att: AttachmentRecord) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const webSync = useWebSyncActions();
  const resolved = useResolvedAttachmentUrl(trayOpen ? webSync?.attachmentResolver : null, att.id);
  const href = resolved.status === "ready" ? resolved.url : buildAttachmentDownloadUrl(attachmentBaseUrl, att.id);

  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-border/50 bg-background/80 px-2 py-1 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        {att.mimeType.startsWith("image/") && resolved.status === "ready" ? (
          <img
            alt={att.filename}
            className="size-6 shrink-0 rounded border border-border/60 object-cover"
            src={resolved.url}
          />
        ) : (
          <PaperclipIcon className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="max-w-44 truncate font-medium text-foreground" title={att.filename}>
          {att.filename}
        </span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
          {formatBytes(att.byteSize)}
        </span>
        {resolved.status === "uploading" ? (
          <Badge size="sm" variant="warning">{t("inspector.attachmentUploading")}</Badge>
        ) : null}
      </div>
      <Button
        aria-label={t("inspector.downloadAttachment", { filename: att.filename })}
        nativeButton={false}
        render={
          <a
            download={att.filename}
            href={href}
            onClick={(event) => onDownload?.(event, att)}
            rel="noreferrer noopener"
            target="_blank"
          />
        }
        size="icon-xs"
        title={t("inspector.downloadAttachment", { filename: att.filename })}
        variant="ghost"
      >
        <DownloadIcon className="size-3" />
      </Button>
    </div>
  );
}

function HeroAttachmentUploadControl({
  documentId,
}: {
  readonly documentId: DocumentId;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  if (!sdkCtx?.client) return null;
  const client = sdkCtx.client;

  const handleFilesSelected = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        try {
          const data = new Uint8Array(await file.arrayBuffer());
          await client.attachments.upload({
            documentId,
            filename: file.name,
            mimeType: file.type || "application/octet-stream",
            data,
          });
        } catch (err) {
          inkadeNotifier.error(t("document.uploadAttachmentFailed", { filename: file.name }), err);
        }
      }
      void invalidateQueryKey(queryClient, inkadeQueryKeys.attachmentsPrefix());
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  return (
    <>
      <input
        className="hidden"
        multiple
        onChange={(e) => void handleFilesSelected(e.target.files)}
        ref={fileInputRef}
        type="file"
      />
      <Button
        className="h-6 gap-1 px-2 text-[11px]"
        disabled={uploading}
        onClick={() => fileInputRef.current?.click()}
        size="xs"
        type="button"
        variant="ghost"
      >
        <UploadIcon className="size-3" />
        <span>{uploading ? t("composer.uploadingAttachments") : t("composer.attachAnyFile")}</span>
      </Button>
    </>
  );
}

export interface DocumentHeroAttachmentsTrayProps {
  readonly open: boolean;
  readonly documentId?: DocumentId | undefined;
  readonly attachments: readonly AttachmentRecord[];
  readonly attachmentBaseUrl: string;
  readonly isReadOnly: boolean;
  readonly onDownloadAttachment?: ((e: React.MouseEvent<HTMLAnchorElement>, att: AttachmentRecord) => void) | undefined;
}

export function DocumentHeroAttachmentsTray({
  open,
  documentId,
  attachments,
  attachmentBaseUrl,
  isReadOnly,
  onDownloadAttachment,
}: DocumentHeroAttachmentsTrayProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const sdkCtx = useOptionalInkadeSdkContext();
  if (attachments.length === 0) return null;

  return (
    <GridDisclosure duration="quick" open={open}>
      <div
        className="mt-1 flex flex-col gap-1.5 rounded-lg border border-border/50 bg-muted/20 p-2"
        data-testid="doc-hero-attachments-tray"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">
            {t("document.attachmentsTrayTitle")}
          </span>
          {!isReadOnly && documentId && sdkCtx?.client ? (
            <HeroAttachmentUploadControl documentId={documentId} />
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {attachments.map((att) => (
            <HeroAttachmentItemRow
              att={att}
              attachmentBaseUrl={attachmentBaseUrl}
              key={att.id}
              onDownload={onDownloadAttachment}
              trayOpen={open}
            />
          ))}
        </div>
      </div>
    </GridDisclosure>
  );
}
