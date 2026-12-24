import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Card } from "@inkade/ui/primitives";
import { PlugIcon, SettingsIcon } from "@inkade/ui/icons";
import type React from "react";

export interface ClipperSetupCardProps {
  readonly onOneClickPair: () => void;
  readonly onOpenOptions: () => void;
  readonly className?: string | undefined;
}

/** Shared unconfigured onboarding card used by popup and side panel shells. */
export function ClipperSetupCard({
  onOneClickPair,
  onOpenOptions,
  className,
}: ClipperSetupCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Card className={className ?? "gap-2 rounded-lg px-3 py-3"}>
      <strong className="text-[13px] font-semibold text-foreground">
        {t("clipper.setupPromptTitle")}
      </strong>
      <span className="text-xs text-muted-foreground">{t("clipper.setupPromptDesc")}</span>
      <div className="flex items-center gap-2">
        <Button className="flex-1" onClick={onOneClickPair} size="sm">
          <PlugIcon className="size-3.5" />
          <span>{t("clipper.oneClickPairBtn")}</span>
        </Button>
        <Button onClick={onOpenOptions} size="sm" variant="outline">
          <SettingsIcon className="size-3.5" />
          <span>{t("clipper.openSettingsBtn")}</span>
        </Button>
      </div>
    </Card>
  );
}
