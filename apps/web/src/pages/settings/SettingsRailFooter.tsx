import { formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useSettingsRailMetrics } from "./useSettingsRailMetrics.ts";

export function SettingsRailFooter(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const rail = useSettingsRailMetrics();

  return (
    <div
      className="flex shrink-0 select-none flex-col gap-1 border-t border-[var(--inkade-divider)] px-3 py-2.5 text-[11px] text-muted-foreground"
      data-slot="settings-workspace-status"
    >
      <div className="truncate text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        {t("settings.railStatusTitle")}
      </div>
      <div className="flex items-center justify-between gap-2">
        <span>{t("settings.railIndexedCoverage")}</span>
        <span className="font-mono tabular-nums">
          {t("settings.railIndexedValue", { indexed: rail.railIndexedDocs, total: rail.railTotalDocs })}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span>{t("settings.railStorageUsage")}</span>
        <span className="font-mono tabular-nums">
          {rail.railUsedBytes !== null ? formatBytes(rail.railUsedBytes) : "—"}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span>{t("settings.railActiveTokens")}</span>
        <span className="font-mono tabular-nums">
          {t("settings.railTokensCount", { count: rail.railActiveTokens })}
        </span>
      </div>
    </div>
  );
}
