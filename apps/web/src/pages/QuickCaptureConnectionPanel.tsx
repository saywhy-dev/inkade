import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Input } from "@inkade/ui";
import type React from "react";

export interface QuickCaptureConnectionPanelProps {
  readonly serverUrl: string;
  readonly token: string;
  readonly onServerUrlChange: (value: string) => void;
  readonly onTokenChange: (value: string) => void;
  readonly onSave: () => void;
}

export function QuickCaptureConnectionPanel({
  serverUrl,
  token,
  onServerUrlChange,
  onTokenChange,
  onSave,
}: QuickCaptureConnectionPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <section className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-2.5">
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        <span>{t("desktop.serverUrlLabel")}</span>
        <Input
          autoComplete="off"
          name="quick-capture-server-url"
          onChange={(e) => onServerUrlChange(e.target.value)}
          size="sm"
          type="url"
          value={serverUrl}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        <span>{t("desktop.tokenLabel")}</span>
        <Input
          autoComplete="new-password"
          name="quick-capture-token"
          onChange={(e) => onTokenChange(e.target.value)}
          size="sm"
          type="password"
          value={token}
        />
      </label>
      <Button onClick={onSave} size="sm" type="button" variant="default">
        {t("desktop.saveConnection")}
      </Button>
    </section>
  );
}
