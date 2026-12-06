import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Input } from "@inkade/ui";
import { RoundTransferHorizontalIcon } from "@solar-icons/react/linear/round-transfer-horizontal";
import { TransferHorizontalIcon } from "@solar-icons/react/linear/transfer-horizontal";
import type React from "react";

export interface DocumentFindReplaceRowProps {
  readonly replaceText: string;
  readonly matchCount: number;
  readonly onChangeReplaceText: (next: string) => void;
  readonly onReplaceCurrent: () => void;
  readonly onReplaceAll: () => void;
  readonly onClose: () => void;
}

export function DocumentFindReplaceRow({
  replaceText,
  matchCount,
  onChangeReplaceText,
  onReplaceCurrent,
  onReplaceAll,
  onClose,
}: DocumentFindReplaceRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-1.5">
      <div className="flex min-w-44 flex-1 items-center sm:min-w-56">
        <Input
          aria-label={t("editor.replaceInputAria")}
          onChange={(e) => onChangeReplaceText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            } else if (e.key === "Enter") {
              e.preventDefault();
              onReplaceCurrent();
            }
          }}
          placeholder={t("editor.replacePlaceholder")}
          size="xs"
          value={replaceText}
        />
      </div>
      <Button
        disabled={matchCount === 0}
        onClick={onReplaceCurrent}
        size="xs"
        type="button"
        variant="outline"
      >
        <TransferHorizontalIcon className="size-3" />
        <span>{t("editor.replaceOne")}</span>
      </Button>
      <Button
        disabled={matchCount === 0}
        onClick={onReplaceAll}
        size="xs"
        type="button"
        variant="outline"
      >
        <RoundTransferHorizontalIcon className="size-3" />
        <span>{t("editor.replaceAll")}</span>
      </Button>
    </div>
  );
}
