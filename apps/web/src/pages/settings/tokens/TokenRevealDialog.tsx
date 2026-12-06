import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  CopyableField,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  MonoPreviewBlock,
} from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";
import { buildMcpConfigSnippet } from "../../../features/connect/mcp-snippet.ts";
import { getApiBaseUrl } from "../../../lib/api.ts";

export interface TokenRevealDialogProps {
  readonly revealedToken: { readonly rawToken: string; readonly name: string } | null;
  readonly onClose: () => void;
}

export function TokenRevealDialog({
  revealedToken,
  onClose,
}: TokenRevealDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const mcpSnippet = useMemo(
    () =>
      revealedToken
        ? buildMcpConfigSnippet({
            baseUrl: getApiBaseUrl() || "http://localhost:3456",
            token: revealedToken.rawToken,
          })
        : "",
    [revealedToken],
  );

  return (
    <Dialog onOpenChange={(open) => { if (!open) onClose(); }} open={Boolean(revealedToken)}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t("settings.tokenCreatedTitle", { name: revealedToken?.name ?? "" })}
          </DialogTitle>
          <DialogDescription>{t("settings.tokenCreatedDesc")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          <CopyableField
            label={t("settings.plaintextTokenLabel")}
            value={revealedToken?.rawToken ?? ""}
          />
          <MonoPreviewBlock
            copiedLabel={t("settings.copiedJson")}
            content={mcpSnippet}
            copyLabel={t("settings.copyMcpJson")}
            maxHeightClassName="max-h-56"
            title={t("settings.mcpConfigJsonLabel")}
          />
        </DialogPanel>
        <DialogFooter>
          <Button onClick={onClose}>{t("settings.savedTokenConfirm")}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
