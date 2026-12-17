import type { DocumentId, DocumentSummary } from "@inkade/core";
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
