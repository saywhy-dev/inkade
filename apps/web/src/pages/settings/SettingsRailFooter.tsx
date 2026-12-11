import { formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useSettingsRailMetrics } from "./useSettingsRailMetrics.ts";

export function SettingsRailFooter(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const rail = useSettingsRailMetrics();

  return (
    <div
      className="flex shrink-0 flex-col gap-1.5 border-t border-[var(--inkade-divider)] px-3 py-3 text-xs"
      data-slot="settings-workspace-status"
    >
      <div className="flex items-center gap-1.5 font-semibold text-foreground">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-muted-foreground/45" />
        <span className="truncate">{t("settings.railStatusTitle")}</span>
      </div>
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>{t("settings.railIndexedCoverage")}</span>
        <span className="font-mono font-medium text-foreground tabular-nums">
          {t("settings.railIndexedValue", { indexed: rail.railIndexedDocs, total: rail.railTotalDocs })}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>{t("settings.railStorageUsage")}</span>
        <span className="font-mono font-medium text-foreground tabular-nums">
          {rail.railUsedBytes !== null ? formatBytes(rail.railUsedBytes) : "—"}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>{t("settings.railActiveTokens")}</span>
        <span className="font-mono font-medium text-foreground tabular-nums">
          {t("settings.railTokensCount", { count: rail.railActiveTokens })}
        </span>
      </div>
    </div>
  );
}
