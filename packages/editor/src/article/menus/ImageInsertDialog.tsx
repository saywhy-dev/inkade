"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
} from "@inkade/ui";
import { ImageIcon, UploadIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef, useState } from "react";
import { normalizeImageUrl } from "../../core/url-utils.ts";
import {
  resolveEditorError,
  TechnicalErrorDetails,
  type EditorResolvedError,
} from "../../core/UserFacingErrorNotice.tsx";

export interface ImageInsertDialogProps {
  readonly open: boolean;
  readonly uploading?: boolean | undefined;
  readonly canUpload: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onInsertUrl: (src: string, alt: string) => void;
  readonly onUploadFile: (file: File) => Promise<void>;
}

export function ImageInsertDialog({
  open,
  uploading = false,
  canUpload,
  onOpenChange,
  onInsertUrl,
  onUploadFile,
}: ImageInsertDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [urlDraft, setUrlDraft] = useState("");
  const [captionDraft, setCaptionDraft] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<EditorResolvedError | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const resetForm = (): void => {
    setUrlDraft("");
    setCaptionDraft("");
    setUrlError(null);
    setUploadError(null);
  };

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      resetForm();
    }
    onOpenChange(nextOpen);
  };

  const handleClose = (): void => {
    handleOpenChange(false);
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = urlDraft.trim();
    if (!trimmed) {
      setUrlError(t("validation.required"));
      return;
    }
    const clean = normalizeImageUrl(trimmed);
    if (!clean) {
      setUrlError(t("validation.urlInvalid"));
      return;
    }
    setUrlError(null);
    onInsertUrl(clean, captionDraft.trim());
    handleClose();
  };

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2">
            <ImageIcon className="size-4 text-muted-foreground" />
            {t("editor.imageUrlTitle")}
          </DialogTitle>
        </DialogHeader>
        <form noValidate onSubmit={handleSubmit}>
          <DialogPanel className="flex flex-col gap-4">
              {canUpload && (
                <div>
                  <input
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      setUploadError(null);
                      void onUploadFile(file)
                        .then(() => {
                          handleClose();
                        })
                        .catch((err) => {
                          setUploadError(resolveEditorError(err, t("editor.imageLoadError")));
                        });
                    }}
                    ref={fileInputRef}
                    type="file"
                  />
                  <Button
                    className="w-full justify-center"
                    loading={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <UploadIcon />
                    {t("editor.imageUploadLocal")}
                  </Button>
                  {uploadError && (
                    <div className="mt-1.5 text-xs text-destructive-text" role="alert">
                      <p>{uploadError.message}</p>
                      <TechnicalErrorDetails detail={uploadError.detail} />
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-foreground" htmlFor="inkade-image-url-input">
                  {t("editor.imageUrlLabel")}
                </label>
                <Input
                  autoFocus
                  id="inkade-image-url-input"
                  onChange={(e) => {
                    setUrlDraft(e.target.value);
                    if (urlError) setUrlError(null);
                  }}
                  placeholder={t("editor.imageUrlPlaceholder")}
                  size="sm"
                  value={urlDraft}
                />
                {urlError && (
                  <p className="text-xs text-destructive-text">{urlError}</p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-foreground" htmlFor="inkade-image-caption-input">
                  {t("editor.imageCaptionLabel")}
                </label>
                <Input
                  id="inkade-image-caption-input"
                  onChange={(e) => setCaptionDraft(e.target.value)}
                  placeholder={t("editor.imageCaptionPlaceholder")}
                  size="sm"
                  value={captionDraft}
                />
              </div>
            </DialogPanel>

            <DialogFooter variant="bare">
              <Button onClick={handleClose} size="sm" type="button" variant="ghost">
                {t("common.cancel")}
              </Button>
              <Button size="sm" type="submit">
                {t("editor.imageInsertUrl")}
              </Button>
            </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
