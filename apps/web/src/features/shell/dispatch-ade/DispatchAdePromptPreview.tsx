import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button } from "@inkade/ui";
import { CheckIcon, CopyIcon } from "@inkade/ui/icons";
import type React from "react";

export interface DispatchAdePromptPreviewProps {
  readonly badgeLabel: string;
  readonly promptPreview: string;
  readonly copied: boolean;
  readonly onCopyPrompt: () => void;
}

export function DispatchAdePromptPreview({
  badgeLabel,
  promptPreview,
  copied,
  onCopyPrompt,
}: DispatchAdePromptPreviewProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t("dialogs.promptPreviewLabel")}
        </span>
        <div className="flex items-center gap-1.5">
          <Badge size="sm" variant="outline">
            {badgeLabel}
          </Badge>
          <Button
            data-testid="dispatch-copy-prompt-btn"
            onClick={onCopyPrompt}
            size="xs"
            type="button"
            variant="ghost"
          >
            {copied ? <CheckIcon className="text-success-text" /> : <CopyIcon />}
            {copied ? t("common.copied") : t("dialogs.copyPrompt")}
          </Button>
        </div>
      </div>
      <pre
        className="max-h-36 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap"
        data-testid="dispatch-prompt-preview"
      >
        {promptPreview}
      </pre>
    </div>
  );
}
