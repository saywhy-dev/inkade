"use client";

import type { BatchSendHighlightsMode } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Menu, MenuItem, MenuPopup, MenuTrigger } from "@inkade/ui";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { CopyIcon } from "@solar-icons/react/linear/copy";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";

export interface MarginaliaBatchBarProps {
  readonly selectedCount: number;
  readonly copiedBatch: boolean;
  readonly batchSending: boolean;
  readonly hasBatchSend: boolean;
  readonly onClearSelection: () => void;
  readonly onCopyChecklist: () => void;
  readonly onBatchSend: (mode: BatchSendHighlightsMode) => void;
}

export function MarginaliaBatchBar({
  selectedCount,
  copiedBatch,
  batchSending,
  hasBatchSend,
  onClearSelection,
  onCopyChecklist,
  onBatchSend,
}: MarginaliaBatchBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (selectedCount === 0) return null;

  return (
    <div
      className="sticky bottom-2 z-20 flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-border bg-card/95 p-2 shadow-[var(--shadow-card)] backdrop-blur-xs"
      data-testid="marginalia-batch-bar"
    >
      <div className="flex items-center gap-1.5">
        <Badge size="sm" variant="info">
          {t("reader.batchSelectedCount", { count: selectedCount })}
        </Badge>
        <button
          aria-label={t("reader.batchClearSelection")}
          className="inline-flex cursor-pointer items-center text-muted-foreground hover:text-foreground"
          onClick={onClearSelection}
          type="button"
        >
          <CloseIcon className="size-3" />
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button
          data-testid="marginalia-batch-copy-btn"
          onClick={onCopyChecklist}
          size="xs"
          type="button"
          variant="outline"
        >
          {copiedBatch ? <CheckIcon className="size-3 text-success-text" /> : <CopyIcon className="size-3" />}
          <span>{copiedBatch ? t("reader.batchCopiedChecklist") : t("reader.batchCopyChecklist")}</span>
        </Button>
        {hasBatchSend && (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  data-testid="marginalia-batch-send-trigger"
                  loading={batchSending}
                  size="xs"
                  type="button"
                  variant="default"
                />
              }
            >
              <SparklesIcon className="size-3" />
              <span>{t("reader.batchReviseTrigger")}</span>
            </MenuTrigger>
            <MenuPopup align="end" side="top">
              <MenuItem
                data-testid="marginalia-batch-ai-rewrite"
                onClick={() => onBatchSend("ai_rewrite")}
              >
                <SparklesIcon className="size-3.5" />
                <span>{t("reader.batchReviseWithAi")}</span>
              </MenuItem>
              <MenuItem
                data-testid="marginalia-batch-agent-dispatch"
                onClick={() => onBatchSend("agent_dispatch")}
              >
                <PlaneIcon className="size-3.5" />
                <span>{t("reader.batchDispatchToAgent")}</span>
              </MenuItem>
            </MenuPopup>
          </Menu>
        )}
      </div>
    </div>
  );
}
