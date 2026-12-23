import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Checkbox,
  CopyableField,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  InlineCallout,
  MonoPreviewBlock,
} from "@inkade/ui";
import { CheckCircleIcon, CopyIcon, ShieldWarningIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { buildMcpConfigSnippet } from "../../../features/connect/mcp-snippet.ts";
import { copyTextWithHostFallback } from "../../../features/shell/embed-host-bridge.ts";
import { getApiBaseUrl } from "../../../lib/api.ts";

export interface TokenRevealDialogProps {
  readonly revealedToken: { readonly rawToken: string; readonly name: string } | null;
  readonly onClose: () => void;
  readonly snippetText?: string | undefined;
  readonly snippetTitle?: React.ReactNode | undefined;
  readonly onCopyConfig?: (() => void) | undefined;
}

export function TokenRevealDialog({
  revealedToken,
  onClose,
  snippetText,
  snippetTitle,
  onCopyConfig,
}: TokenRevealDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [savedConfirmed, setSavedConfirmed] = useState(false);

  useEffect(() => {
    setCopyState("idle");
    setSavedConfirmed(false);
  }, [revealedToken?.rawToken]);

  const mcpSnippet = useMemo(() => {
    if (!revealedToken) return "";
    if (snippetText) return snippetText;
    const fallbackOrigin = typeof window !== "undefined" ? window.location.origin : "";
    return buildMcpConfigSnippet({
      baseUrl: getApiBaseUrl() || fallbackOrigin,
      token: revealedToken.rawToken,
    });
  }, [revealedToken, snippetText]);

  const handleCopySecret = async (): Promise<void> => {
    if (!revealedToken?.rawToken) return;
    try {
      const copied = await copyTextWithHostFallback(revealedToken.rawToken);
      setCopyState(copied ? "copied" : "failed");
    } catch {
      setCopyState("failed");
    }
  };

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && savedConfirmed) onClose();
      }}
      open={Boolean(revealedToken)}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t("settings.tokenCreatedTitle", { name: revealedToken?.name ?? "" })}
          </DialogTitle>
          <DialogDescription>{t("settings.tokenCreatedDesc")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          <InlineCallout icon={<ShieldWarningIcon />} tone="warning">
            {t("settings.tokenCopyConfirmRequired")}
          </InlineCallout>
          <CopyableField
            label={t("settings.plaintextTokenLabel")}
            value={revealedToken?.rawToken ?? ""}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              data-testid="token-reveal-copy-btn"
              onClick={() => void handleCopySecret()}
              size="xs"
              type="button"
              variant={copyState === "failed" ? "destructive-outline" : "outline"}
            >
              {copyState === "copied" ? (
                <CheckCircleIcon className="size-3.5 text-success-text" />
              ) : (
                <CopyIcon className="size-3.5" />
              )}
              <span>
                {copyState === "failed"
                  ? t("settings.tokenCopyRetryBtn")
                  : t("connect.copyTokenBtn")}
              </span>
            </Button>
            {copyState === "copied" ? (
              <span className="text-[11px] text-success-text" data-testid="token-reveal-copy-success">
                {t("settings.tokenCopySuccessHint")}
              </span>
            ) : null}
            {copyState === "failed" ? (
              <span className="text-[11px] text-destructive-text" data-testid="token-reveal-copy-failed">
                {t("settings.tokenCopyFailedHint")}
              </span>
            ) : null}
          </div>
          <MonoPreviewBlock
            copiedLabel={t("settings.copiedJson")}
            content={mcpSnippet}
            copyLabel={t("settings.copyMcpJson")}
            maxHeightClassName="max-h-56"
            onCopy={onCopyConfig}
            title={snippetTitle ?? t("settings.mcpConfigJsonLabel")}
          />
          <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
            <Checkbox
              checked={savedConfirmed}
              data-testid="token-reveal-saved-confirm"
              onCheckedChange={(checked) => setSavedConfirmed(Boolean(checked))}
            />
            <span>{t("settings.tokenCopyConfirmCheckbox")}</span>
          </label>
        </DialogPanel>
        <DialogFooter>
          <Button
            data-testid="token-reveal-close-btn"
            disabled={!savedConfirmed}
            onClick={onClose}
          >
            {t("settings.savedTokenConfirm")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
