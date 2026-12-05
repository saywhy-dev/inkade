import { type DocumentId, type Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { Button, Spinner } from "@inkade/ui";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { DangerCircleIcon } from "@solar-icons/react/linear/danger-circle";
import { FileSendIcon } from "@solar-icons/react/linear/file-send";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { showErrorToast, showSuccessToast } from "../../lib/undo.ts";

export interface UniversalDropzoneProviderProps {
  readonly spaces: readonly Space[];
  readonly disabled?: boolean | undefined;
  readonly onOpenDocument: (docId: DocumentId) => void;
  readonly children: React.ReactNode;
}

interface DropJobState {
  readonly filename: string;
  readonly status: "uploading" | "done" | "error";
  readonly errorMessage?: string | undefined;
  readonly file: File;
}

function hasExternalFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes("Files");
}

export function UniversalDropzoneProvider({
  spaces,
  disabled = false,
  onOpenDocument,
  children,
}: UniversalDropzoneProviderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const dragDepthRef = useRef(0);
  const [draggingExternal, setDraggingExternal] = useState(false);
  const [job, setJob] = useState<DropJobState | null>(null);

  const pickInboxSpaceId = useCallback(() => {
    const active = spaces.filter((s) => s.archivedAt === null);
    return active.find((s) => s.slug === "inbox")?.id ?? active[0]?.id;
  }, [spaces]);

  const ingestDroppedFile = useCallback(
    async (file: File) => {
      const lower = file.name.toLowerCase();
      const mime = (file.type || "").toLowerCase();
      const targetSpaceId = pickInboxSpaceId();
      setJob({ filename: file.name, status: "uploading", file });

      try {
        let createdDocId: DocumentId | null = null;
        if (mime === "application/pdf" || lower.endsWith(".pdf")) {
          const res = await client.pdf.upload({
            file,
            filename: file.name,
            ...(targetSpaceId ? { spaceId: targetSpaceId } : {}),
          });
          createdDocId = res.document.id;
        } else if (
          mime.startsWith("audio/") ||
          /\.(mp3|wav|m4a|webm|ogg)$/i.test(lower)
        ) {
          const res = await client.ingestAudio.transcribe({
            file,
            filename: file.name,
            ...(targetSpaceId ? { spaceId: targetSpaceId } : {}),
            target: "clip",
          });
          createdDocId = res.document?.id ?? null;
        } else if (lower.endsWith(".docx")) {
          const res = await client.documents.importDocx({
            file,
            filename: file.name,
            ...(targetSpaceId ? { spaceId: targetSpaceId } : {}),
          });
          createdDocId = res.document.id;
        } else if (mime.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif)$/i.test(lower)) {
          if (!targetSpaceId) {
            throw new Error(t("dropzone.noTargetSpaceError"));
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          const uploaded = await client.attachments.upload({
            filename: file.name,
            mimeType: file.type || "image/png",
            data: bytes,
          });
          const title = file.name.replace(/\.[^.]+$/, "").trim() || file.name;
          const doc = await client.documents.create({
            spaceId: targetSpaceId,
            kind: "clip",
            title,
            contentMarkdown: `![${file.name}](${uploaded.downloadUrl})\n`,
            tags: ["image"],
          });
          createdDocId = doc.id;
        } else if (
          mime.startsWith("text/") ||
          /\.(md|markdown|txt)$/i.test(lower)
        ) {
          if (!targetSpaceId) {
            throw new Error(t("dropzone.noTargetSpaceError"));
          }
          const rawText = await file.text();
          const title = file.name.replace(/\.(md|markdown|txt)$/i, "").trim() || file.name;
          const doc = await client.documents.create({
            spaceId: targetSpaceId,
            kind: "article",
            title,
            contentMarkdown: rawText,
          });
          createdDocId = doc.id;
        } else {
          throw new Error(t("dropzone.unsupportedTypeError", { filename: file.name }));
        }

        await Promise.all([
          queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] }),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() }),
        ]);

        setJob({ filename: file.name, status: "done", file });
        showSuccessToast(t("dropzone.ingestSuccessToast", { filename: file.name }));
        if (createdDocId) {
          onOpenDocument(createdDocId);
        }
        window.setTimeout(() => {
          setJob((cur) => (cur?.filename === file.name && cur.status === "done" ? null : cur));
        }, 2500);
      } catch (err) {
        const msg = err instanceof Error ? err.message : t("common.unknownError");
        setJob({ filename: file.name, status: "error", errorMessage: msg, file });
        showErrorToast(t("dropzone.ingestFailedToast", { filename: file.name }), err);
      }
    },
    [client.attachments, client.documents, client.ingestAudio, client.pdf, onOpenDocument, pickInboxSpaceId, queryClient, t],
  );

  useEffect(() => {
    if (disabled || typeof window === "undefined") return;

    const onDragEnter = (event: DragEvent) => {
      if (!hasExternalFiles(event)) return;
      // Let localized dropzones inside inputs/dialogs handle their own drops when focused inside dialogs
      const targetEl = event.target as HTMLElement | null;
      if (targetEl?.closest('[data-testid="quick-capture-dialog"], [role="dialog"]')) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setDraggingExternal(true);
    };

    const onDragOver = (event: DragEvent) => {
      if (!hasExternalFiles(event)) return;
      const targetEl = event.target as HTMLElement | null;
      if (targetEl?.closest('[data-testid="quick-capture-dialog"], [role="dialog"]')) return;
      event.preventDefault();
    };

    const onDragLeave = (event: DragEvent) => {
      if (!hasExternalFiles(event)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDraggingExternal(false);
      }
    };

    const onDrop = (event: DragEvent) => {
      if (!hasExternalFiles(event)) return;
      dragDepthRef.current = 0;
      setDraggingExternal(false);
      const targetEl = event.target as HTMLElement | null;
      if (
        targetEl?.closest(
          '[data-testid="quick-capture-dialog"], [role="dialog"], .ProseMirror, [data-testid="quick-capture-composer"]',
        )
      ) {
        return;
      }
      event.preventDefault();
      const firstFile = event.dataTransfer?.files?.[0];
      if (firstFile) {
        void ingestDroppedFile(firstFile);
      }
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [disabled, ingestDroppedFile]);

  return (
    <>
      {children}

      {draggingExternal && (
        <div
          className="pointer-events-none fixed inset-3 z-50 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-background/85 backdrop-blur-xs"
          data-inkade-ui-overlay="true"
          data-testid="universal-dropzone-overlay"
        >
          <FileSendIcon className="size-8 text-primary" />
          <p className="text-sm font-semibold text-foreground">{t("dropzone.overlayTitle")}</p>
          <p className="text-xs text-muted-foreground">{t("dropzone.overlayDesc")}</p>
        </div>
      )}

      {job && (
        <div
          className="fixed right-4 bottom-4 z-50 flex max-w-sm items-center gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs shadow-[var(--shadow-overlay)]"
          data-testid="universal-dropzone-progress"
          role="status"
        >
          {job.status === "uploading" ? (
            <Spinner className="size-3.5 shrink-0 text-primary" size="xs" />
          ) : job.status === "done" ? (
            <CheckCircleIcon className="size-4 shrink-0 text-success-text" />
          ) : (
            <DangerCircleIcon className="size-4 shrink-0 text-destructive-text" />
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-foreground">{job.filename}</p>
            <p className="truncate text-[11px] text-muted-foreground">
              {job.status === "uploading"
                ? t("dropzone.statusIngesting")
                : job.status === "done"
                  ? t("dropzone.statusDone")
                  : job.errorMessage || t("dropzone.statusFailed")}
            </p>
          </div>
          {job.status === "error" && (
            <Button
              onClick={() => void ingestDroppedFile(job.file)}
              size="xs"
              type="button"
              variant="outline"
            >
              {t("common.retry")}
            </Button>
          )}
          <Button
            aria-label={t("common.close")}
            onClick={() => setJob(null)}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <CloseIcon className="size-3" />
          </Button>
        </div>
      )}
    </>
  );
}
