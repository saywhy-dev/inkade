import { useInkadeTranslation } from "@inkade/i18n";
import { FormControl, FormField, FormItem, FormMessage, Input, Spinner } from "@inkade/ui";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import type React from "react";
import type { QuickCaptureIngest } from "../useQuickCaptureIngest.ts";

/** Borderless title row for note/task modes; Enter hands focus back to the body composer. */
export function QuickCaptureTitleField({ ingest }: { readonly ingest: QuickCaptureIngest }): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <FormField
      control={ingest.form.control}
      name="title"
      render={({ field }) => (
        <FormItem className="w-full gap-0">
          <FormControl>
            <Input
              {...field}
              aria-label={ingest.watchedMode === "task" ? t("composer.titleTaskPlaceholder") : t("composer.titleNotePlaceholder")}
              autoFocus
              className="w-full px-0.5 text-base font-semibold text-foreground placeholder:text-muted-foreground/70"
              data-testid="quick-capture-title-input"
              onChange={(event) => field.onChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  ingest.composerRef.current?.focus();
                }
              }}
              placeholder={
                ingest.watchedMode === "task"
                  ? t("composer.titleTaskPlaceholder")
                  : t("composer.titleNotePlaceholder")
              }
              ref={(el) => {
                field.ref(el);
                ingest.titleInputRef.current = el;
              }}
              unstyled
              value={field.value}
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/** Borderless rich Markdown canvas with drag-and-drop image ingestion. */
export function QuickCaptureBodyField({
  ingest,
  showTitle,
}: {
  readonly ingest: QuickCaptureIngest;
  readonly showTitle: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <FormField
      control={ingest.form.control}
      name="text"
      render={({ field }) => (
        <FormItem className="w-full gap-1.5">
          <div
            className={`w-full rounded-md transition-colors ${ingest.isDraggingImage ? "bg-primary/5" : ""}`}
            data-dropzone-owned="true"
            onDragLeave={() => ingest.setIsDraggingImage(false)}
            onDragOver={(e) => {
              e.preventDefault();
              ingest.setIsDraggingImage(true);
            }}
            onDrop={ingest.handleDrop}
          >
            <FormControl>
              <RichMarkdownComposer
                ariaLabel={t("dialogs.thoughtLabel")}
                autoFocus={!showTitle}
                className={ingest.isDraggingImage ? "border-primary" : undefined}
                minRows={ingest.watchedMode === "daily" ? 3 : 4}
                onChange={(md) => field.onChange(md)}
                onFetchUrlTitle={ingest.handleComposerFetchUrlTitle}
                onIngestUrl={ingest.handleComposerIngestUrl}
                onSubmit={() => void ingest.handleCreateIntent("create")}
                onUploadFile={ingest.handleComposerUploadFile}
                placeholder={
                  ingest.watchedMode === "task"
                    ? t("composer.bodyTaskPlaceholder")
                    : ingest.watchedMode === "inbox"
                      ? t("desktop.contentPlaceholder")
                      : t("dialogs.thoughtPlaceholder")
                }
                preset="composer"
                ref={ingest.composerRef}
                spaces={ingest.activeSpaces}
                surfaceClassName="transition-[min-height] duration-150"
                templates={ingest.composerTemplates}
                testId="quick-capture-composer"
                value={field.value}
                variant="borderless"
                workspaceDocs={ingest.composerDocs}
              />
            </FormControl>
          </div>
          {ingest.uploadingImage ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-primary">
              <Spinner className="size-3" size="xs" />
              <span>{t("dialogs.uploadingImage")}</span>
            </span>
          ) : null}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
