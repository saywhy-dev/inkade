import type { DocumentId, DocumentSummary, EntityCommentListItem } from "@inkade/core";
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
  Input,
  ScrollArea,
  SelectPopoverList,
  type SelectPopoverOption,
} from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";

interface HighlightsInsertDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly targetDocs: readonly DocumentSummary[];
  readonly targetDocId: DocumentId | null;
  readonly onSelectTarget: (docId: DocumentId) => void;
  readonly searchText: string;
  readonly onSearchTextChange: (next: string) => void;
  readonly selectedCount: number;
  readonly selectedItems?: readonly EntityCommentListItem[] | undefined;
  readonly inserting: boolean;
  readonly onConfirm: () => void;
}

export function HighlightsInsertDialog({
  open,
  onOpenChange,
  targetDocs,
  targetDocId,
  onSelectTarget,
  searchText,
  onSearchTextChange,
  selectedCount,
  selectedItems,
  inserting,
  onConfirm,
}: HighlightsInsertDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const options = useMemo<readonly SelectPopoverOption<DocumentId>[]>(
    () =>
      targetDocs.map((doc) => ({
        value: doc.id,
        label: doc.title.trim() || t("common.untitled"),
        selected: doc.id === targetDocId,
        testId: `highlights-insert-target-${doc.id}`,
      })),
    [targetDocId, t, targetDocs],
  );

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-md" data-testid="highlights-insert-dialog">
        <DialogHeader>
          <DialogTitle>{t("library.highlightsInsertDialogTitle")}</DialogTitle>
          <DialogDescription>
            {t("library.highlightsInsertDialogDesc", { count: selectedCount })}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-2">
          <label className="text-[11px] font-medium text-muted-foreground" htmlFor="highlights-insert-search">
            {t("library.highlightsInsertTargetLabel")}
          </label>
          <Input
            data-testid="highlights-insert-target-search"
            id="highlights-insert-search"
            onChange={(event) => onSearchTextChange(event.target.value)}
            placeholder={t("library.highlightsInsertTargetSearch")}
            size="sm"
            type="text"
            value={searchText}
          />
          <ScrollArea className="max-h-64" lockAxis="x" scrollFade>
            <SelectPopoverList<DocumentId>
              ariaLabel={t("library.highlightsInsertTargetLabel")}
              emptyLabel={t("library.highlightsInsertTargetEmpty")}
              onSelect={(option) => onSelectTarget(option.value)}
              options={options}
              selectedValue={targetDocId}
              testId="highlights-insert-target-list"
            />
          </ScrollArea>
          {selectedItems && selectedItems.length > 0 ? (
            <div
              className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-muted/25 p-2.5 text-[11px]"
              data-testid="highlights-insert-preview"
            >
              <span className="font-medium text-muted-foreground">
                {t("entities.highlightInsertPreviewTitle", { count: selectedItems.length })}
              </span>
              <ol className="flex max-h-28 list-decimal flex-col gap-1 overflow-y-auto pl-4 text-foreground/85">
                {selectedItems.map((item) => {
                  const sourceTitle = item.targetTitle
                    ? item.targetTitle.trim() || item.targetId
                    : item.targetId;
                  const rawSnippet =
                    item.anchor && item.anchor.quote
                      ? item.anchor.quote.trim()
                      : item.bodyMarkdown.trim();
                  const snippet = rawSnippet.slice(0, 72);
                  return (
                    <li className="truncate" key={item.id}>
                      <span className="font-medium">{sourceTitle}</span>
                      {snippet ? <span className="text-muted-foreground"> · {snippet}</span> : null}
                    </li>
                  );
                })}
              </ol>
            </div>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button disabled={inserting} onClick={() => onOpenChange(false)} size="sm" type="button" variant="outline">
            {t("common.cancel")}
          </Button>
          <Button
            data-testid="highlights-insert-confirm-btn"
            disabled={!targetDocId || selectedCount === 0}
            loading={inserting}
            onClick={onConfirm}
            size="sm"
            type="button"
            variant="default"
          >
            {t("library.highlightsInsertConfirm")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
