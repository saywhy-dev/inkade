import { useInkadeTranslation } from "@inkade/i18n";
import { FormControl, FormField, FormItem, FormMessage, Input } from "@inkade/ui";
import { CloseIcon, HashtagIcon, Link2Icon } from "@inkade/ui/icons";
import type React from "react";
import { parseCaptureTags } from "../../features/capture/quick-capture-core.ts";
import { TagsPickerChip } from "./composer-chips.tsx";
import { removeTagText } from "./quick-capture-presets.ts";
import type { QuickCaptureIngest } from "../useQuickCaptureIngest.ts";

export function QuickCaptureOptionalFields({
  ingest,
  tagsFieldVisible,
  urlFieldVisible,
  tagOptions,
}: {
  readonly ingest: QuickCaptureIngest;
  readonly tagsFieldVisible: boolean;
  readonly urlFieldVisible: boolean;
  readonly tagOptions: readonly string[];
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!urlFieldVisible && !tagsFieldVisible) return null;
  const selectedTags = parseCaptureTags(ingest.watchedTagsText);
  return (
    <div className="flex flex-col gap-2">
      {tagsFieldVisible ? (
        <div className="flex flex-wrap items-center gap-1">
          {selectedTags.map((tag) => (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/45 py-0.5 pr-1 pl-2 text-[11px] font-medium text-foreground"
              key={tag}
            >
              <span className="max-w-32 truncate">#{tag}</span>
              <button
                aria-label={t("common.remove")}
                className="inline-flex size-3.5 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={() => ingest.form.setValue("tagsText", removeTagText(ingest.watchedTagsText, tag), { shouldDirty: true })}
                type="button"
              >
                <CloseIcon className="size-2.5" />
              </button>
            </span>
          ))}
          <TagsPickerChip ingest={ingest} tagOptions={tagOptions} />
        </div>
      ) : null}
      <div className={`grid grid-cols-1 gap-2 ${urlFieldVisible && tagsFieldVisible ? "sm:grid-cols-2" : ""}`}>
        {tagsFieldVisible ? (
          <FormField
            control={ingest.form.control}
            name="tagsText"
            render={({ field }) => (
              <FormItem className="w-full gap-1">
                <FormControl>
                  <Input {...field} aria-label={t("dialogs.tagsOptionalLabel")} className="w-full" placeholder={t("dialogs.quickCaptureTagsPlaceholder")} size="sm" startAddon={<HashtagIcon />} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        ) : null}
        {urlFieldVisible ? (
          <FormField
            control={ingest.form.control}
            name="sourceUrl"
            render={({ field }) => (
              <FormItem className="w-full gap-1">
                <FormControl>
                  <Input
                    {...field}
                    aria-label={t("dialogs.sourceUrlOptional")}
                    className="w-full"
                    onChange={(e) => {
                      field.onChange(e);
                      ingest.setIngestedResult(null);
                    }}
                    placeholder="https://..."
                    size="sm"
                    startAddon={<Link2Icon />}
                    type="url"
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        ) : null}
      </div>
    </div>
  );
}
