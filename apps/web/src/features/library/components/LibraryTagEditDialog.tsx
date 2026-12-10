import type { DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  TagChipsInput,
} from "@inkade/ui";
import { CloseIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useState } from "react";

export interface LibraryTagEditDialogProps {
  readonly doc: DocumentSummary | null;
  readonly suggestions: readonly string[];
  readonly pending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCommit: (nextTags: readonly string[]) => void;
}

/**
 * Lightweight tag editor opened from every document context menu (List / Grid / Board / Table).
 * Kept intentionally minimal: one chip input, Enter/click to remove, `⌘⏎` to save.
 */
export function LibraryTagEditDialog({
  doc,
  suggestions,
  pending,
  onOpenChange,
  onCommit,
}: LibraryTagEditDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [tags, setTags] = useState<string[]>(() => [...(doc?.tags ?? [])]);

  useEffect(() => {
    setTags([...(doc?.tags ?? [])]);
  }, [doc]);

  const tagSuggestions = suggestions.map((tag) => ({ tag }));

  return (
    <Dialog onOpenChange={onOpenChange} open={doc !== null}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("library.manageTagsTitle")}</DialogTitle>
          <DialogDescription>
            {t("library.manageTagsDesc", { title: doc?.title ?? "" })}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <TagChipsInput
            onChange={(next) => setTags(next)}
            placeholder={t("library.addTagPlaceholder")}
            suggestions={tagSuggestions}
            tags={tags}
          />
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            <CloseIcon className="size-3.5" />
            <span>{t("common.cancel")}</span>
          </Button>
          <Button
            loading={pending}
            onClick={() => onCommit(tags)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) onCommit(tags);
            }}
            size="sm"
            variant="secondary"
          >
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
