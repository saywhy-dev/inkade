import { formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, InlineCallout, resolveUserFacingError, Spinner } from "@inkade/ui";
import {
  AlertCircleIcon,
  BookOpenIcon,
  CloseIcon,
  DocumentIcon,
  DocumentTextIcon,
  FileAudioIcon,
  FileCodeIcon,
  FileSpreadsheetIcon,
  ImageIcon,
  PlusIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useResolvedAttachmentUrl } from "../../lib/attachment-resolver.ts";
import { useOptionalWebSyncContext } from "../../features/sync/web-sync-context.ts";
import {
  QuickCaptureDisclosure,
  useQuickCaptureActions,
  useQuickCaptureAttachments,
  useQuickCaptureDraft,
} from "./quick-capture-context.tsx";
import {
  isImageAttachment,
  isPdfAttachment,
  type PendingComposerAttachment,
} from "./quick-capture-types.ts";

function resolveAttachmentFileIcon(mimeType: string, filename: string): React.ReactElement {
  const lowerName = filename.toLowerCase();
  const lowerMime = mimeType.toLowerCase();
  if (isPdfAttachment(mimeType, filename) || /\.(md|markdown|txt|docx?)$/i.test(lowerName)) {
    return <DocumentTextIcon className="size-3.5 shrink-0 text-primary" />;
  }
  if (lowerMime.startsWith("audio/") || /\.(mp3|wav|m4a|webm|ogg)$/i.test(lowerName)) {
    return <FileAudioIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (/\.(csv|xlsx?|tsv)$/i.test(lowerName)) {
    return <FileSpreadsheetIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (/\.(ts|tsx|js|jsx|json|py|rs|go|css|html|yaml|yml)$/i.test(lowerName)) {
    return <FileCodeIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  return <DocumentIcon className="size-3.5 shrink-0 text-muted-foreground" />;
}

function ImageAttachmentPreview({
  item,
}: {
  readonly item: PendingComposerAttachment;
}): React.ReactElement {
  const webSync = useOptionalWebSyncContext();
  const resolved = useResolvedAttachmentUrl(
    webSync?.attachmentResolver ?? null,
    item.attachmentId ?? null,
  );
  const src = resolved.status === "ready" ? resolved.url : item.downloadUrl;
  if (!src) {
    return (
      <span className="flex size-7 shrink-0 items-center justify-center rounded border border-border/60 bg-muted/60">
        <ImageIcon className="size-3.5 text-muted-foreground" />
      </span>
    );
  }
  return (
    <img
      alt={item.filename}
      className="size-7 shrink-0 rounded border border-border/60 object-cover"
      src={src}
    />
  );
}

function AttachmentTrayItem({
  item,
}: {
  readonly item: PendingComposerAttachment;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const actions = useQuickCaptureActions();
  const isImage = isImageAttachment(item.mimeType, item.filename);
  const isUploading = item.status === "uploading";
  const isError = item.status === "error";
  const resolvedError = isError ? resolveUserFacingError(item.errorMessage) : null;

  return (
    <div
      className="group/att flex max-w-[230px] shrink-0 items-center gap-1.5 rounded-lg border border-border/70 bg-muted/40 py-1 pr-1 pl-1.5 text-xs"
      data-attachment-status={item.status}
      data-testid="quick-capture-attachment-item"
    >
      {isImage ? (
        <ImageAttachmentPreview item={item} />
      ) : (
        <span className="flex size-6 shrink-0 items-center justify-center rounded bg-background/75">
          {resolveAttachmentFileIcon(item.mimeType, item.filename)}
        </span>
      )}

      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-foreground" title={item.filename}>
          {item.filename}
        </p>
        <div className="flex items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
          <span>{formatBytes(item.byteSize)}</span>
          {isUploading ? <Spinner className="size-3 text-primary" /> : null}
          {isError && resolvedError ? (
            <span
              aria-label={resolvedError.description}
              className="inline-flex items-center text-destructive-text"
              title={resolvedError.description}
            >
              <AlertCircleIcon className="size-3" />
            </span>
          ) : null}
        </div>
      </div>

      {isImage && item.status === "ready" ? (
        <Button
          aria-label={t("composer.attachmentInsertInline")}
          className="h-5 px-1.5 text-[11px]"
          data-testid="quick-capture-attachment-insert"
          onClick={() => actions.insertAttachmentInline(item.localId)}
          size="xs"
          title={t("composer.attachmentInsertInline")}
          type="button"
          variant={item.insertedInline ? "secondary" : "ghost"}
        >
          <PlusIcon className="size-2.5" />
          <span>{t("composer.attachmentInsertInline")}</span>
        </Button>
      ) : null}

      <Button
        aria-label={t("composer.attachmentRemoveAria")}
        className="size-5 shrink-0 text-muted-foreground hover:text-foreground"
        data-testid="quick-capture-attachment-remove"
        onClick={() => actions.removeAttachment(item.localId)}
        size="icon-xs"
        title={t("composer.attachmentRemoveAria")}
        type="button"
        variant="ghost"
      >
        <CloseIcon />
      </Button>
    </div>
  );
}

/**
 * Compact horizontal attachment tray inside `QuickCaptureDisclosure` (`GridDisclosure duration="quick"`).
 * Renders image previews with inline insert, generic file chips with size/progress, and a smart
 * single-PDF study import CTA when title & body are empty.
 */
export function ComposerAttachmentTray(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const attachments = useQuickCaptureAttachments();
  const actions = useQuickCaptureActions();
  const hasAttachments = attachments.items.length > 0;
  const hasPendingBind = attachments.pendingBindRecovery !== null;
  const failedAttachment = attachments.items.find((item) => item.status === "error");
  const resolvedFailedAttachment = failedAttachment
    ? resolveUserFacingError(failedAttachment.errorMessage)
    : null;
  const showPdfStudyCta = Boolean(
    !hasPendingBind && attachments.singlePdfCandidate && !draft.title.trim() && !draft.text.trim(),
  );

  return (
    <QuickCaptureDisclosure open={hasAttachments || hasPendingBind}>
      <div
        aria-label={t("composer.attachFiles")}
        className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-muted/25 px-2.5 py-2"
        data-testid="quick-capture-attachment-tray"
        role="region"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">
            {attachments.uploading
              ? t("composer.uploadingAttachments")
              : `${t("composer.attachmentTrayTitle")} (${attachments.items.length})`}
          </span>
          {showPdfStudyCta ? (
            <Button
              data-testid="quick-capture-import-pdf-cta"
              loading={attachments.importingPdf}
              onClick={() => void actions.importSinglePdfAsStudy()}
              size="xs"
              type="button"
              variant="outline"
            >
              <BookOpenIcon className="size-3" />
              <span>{t("composer.importPdfStudyCta")}</span>
            </Button>
          ) : null}
        </div>
        {resolvedFailedAttachment ? (
          <InlineCallout
            className="px-2 py-1.5"
            role="status"
            testId="quick-capture-attachment-upload-error"
            tone="danger"
          >
            <div className="flex flex-col gap-1">
              <span>{resolvedFailedAttachment.description}</span>
              {resolvedFailedAttachment.technicalDetail ? (
                <details className="text-[11px] opacity-85">
                  <summary className="cursor-pointer select-none">{t("common.errorTechnicalDetails")}</summary>
                  <pre className="mt-1 max-h-20 overflow-auto whitespace-pre-wrap break-words font-mono">
                    {resolvedFailedAttachment.technicalDetail}
                  </pre>
                </details>
              ) : null}
            </div>
          </InlineCallout>
        ) : null}
        {hasPendingBind ? (
          <InlineCallout
            actions={
              <Button
                data-testid="quick-capture-attachment-bind-retry"
                disabled={attachments.rebindingAttachments}
                loading={attachments.rebindingAttachments}
                onClick={() => void actions.retryAttachmentBind()}
                size="xs"
                type="button"
                variant="outline"
              >
                {t("composer.attachmentBindRetryCta")}
              </Button>
            }
            className="justify-between px-2 py-1.5"
            role="status"
            testId="quick-capture-attachment-bind-recovery"
            tone="danger"
          >
            {t("composer.attachmentBindFailedRetained")}
          </InlineCallout>
        ) : null}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:thin]">
          {attachments.items.map((item) => (
            <AttachmentTrayItem item={item} key={item.localId} />
          ))}
        </div>
      </div>
    </QuickCaptureDisclosure>
  );
}
