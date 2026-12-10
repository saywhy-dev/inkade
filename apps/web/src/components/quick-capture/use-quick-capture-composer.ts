import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback } from "react";
import { uploadQuickCaptureAttachment } from "../../features/capture/quick-capture-core.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getInkadeClient } from "../../lib/api.ts";
import type { CaptureUiState, QuickCaptureTemplateOption } from "./quick-capture-types.ts";
import type { useQuickCaptureFormState } from "./use-quick-capture-form-state.ts";

type FormApi = Pick<ReturnType<typeof useQuickCaptureFormState>, "getValues" | "setValue">;

export interface UseQuickCaptureComposerParams {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly getValues: FormApi["getValues"];
  readonly setValue: FormApi["setValue"];
  readonly composerRef: React.RefObject<RichMarkdownComposerHandle | null>;
  readonly setUi: React.Dispatch<React.SetStateAction<CaptureUiState>>;
  readonly composerTemplates: readonly QuickCaptureTemplateOption[];
}

/** Composer-surface side effects: cursor insertion, live Markdown reads, uploads, templates. */
export function useQuickCaptureComposer({
  t,
  getValues,
  setValue,
  composerRef,
  setUi,
  composerTemplates,
}: UseQuickCaptureComposerParams) {
  const insertMarkdownAtCursor = useCallback((snippet: string) => {
    if (composerRef.current) {
      composerRef.current.insertText(snippet);
      setValue("text", composerRef.current.flushMarkdown(), { shouldDirty: true, shouldValidate: true });
      return;
    }
    const prev = getValues("text");
    setValue("text", prev ? `${prev}\n${snippet}` : snippet, { shouldDirty: true, shouldValidate: true });
  }, [composerRef, getValues, setValue]);

  const readLiveMarkdown = useCallback((): string => {
    const live = composerRef.current?.flushMarkdown();
    return live !== undefined ? live : getValues("text");
  }, [composerRef, getValues]);

  const uploadImageFiles = useCallback(async (files: readonly File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith("image/"));
    if (imageFiles.length === 0) return;
    setUi((prev) => ({ ...prev, uploadingImage: true }));
    try {
      const links: string[] = [];
      for (const file of imageFiles) {
        const uploaded = await uploadQuickCaptureAttachment(getInkadeClient(), file);
        links.push(`![${uploaded.attachment.filename}](${uploaded.downloadUrl})`);
      }
      if (links.length > 0) {
        insertMarkdownAtCursor(links.join("\n"));
        inkadeNotifier.success(t("dialogs.imageUploaded"));
      }
    } catch (err) {
      inkadeNotifier.error(t("dialogs.imageUploadFailed"), err);
    } finally {
      setUi((prev) => ({ ...prev, uploadingImage: false }));
    }
  }, [insertMarkdownAtCursor, setUi, t]);

  const handleComposerUploadFile = useCallback(async (file: File) => {
    setUi((p) => ({ ...p, uploadingImage: true }));
    try {
      const uploaded = await uploadQuickCaptureAttachment(getInkadeClient(), file);
      return { url: uploaded.downloadUrl, filename: uploaded.attachment.filename };
    } finally {
      setUi((p) => ({ ...p, uploadingImage: false }));
    }
  }, [setUi]);

  const applyTemplate = useCallback((templateId: string) => {
    const template = composerTemplates.find((tpl) => tpl.id === templateId);
    if (!template) return;
    setValue("templateId", templateId);
    const prev = readLiveMarkdown();
    const next = prev.trim() ? `${template.contentMarkdown}\n\n${prev}` : template.contentMarkdown;
    composerRef.current?.setContent(next);
    setValue("text", next, { shouldDirty: true, shouldValidate: true });
    inkadeNotifier.success(t("composer.templateApplied"), template.name);
  }, [composerRef, composerTemplates, readLiveMarkdown, setValue, t]);

  return { insertMarkdownAtCursor, readLiveMarkdown, uploadImageFiles, handleComposerUploadFile, applyTemplate };
}
