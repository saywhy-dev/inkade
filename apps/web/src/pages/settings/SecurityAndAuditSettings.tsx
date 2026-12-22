import { useInkadeTranslation } from "@inkade/i18n";
import { SettingsGroup, SettingsSectionHeader } from "@inkade/ui";
import type React from "react";
import { AuditLogsSection } from "./AuditLogsSettings.tsx";
import { SecurityRuntimeSection } from "./SecuritySettings.tsx";

export function SecurityAndAuditSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionSecurityAuditDesc")}
        title={t("settings.sectionSecurityAuditLabel")}
      />
      <SettingsGroup title={t("settings.auditActionDistinctionTitle")}>
        <div
          className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3 sm:px-5"
          data-testid="security-three-action-distinction"
        >
          <div className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/20 p-3">
            <span className="text-xs font-semibold text-foreground">
              {t("settings.auditActionStopRun")}
            </span>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t("settings.auditActionStopRunDesc")}
            </p>
          </div>
          <div className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/20 p-3">
            <span className="text-xs font-semibold text-foreground">
              {t("settings.auditActionRevokeFuture")}
            </span>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t("settings.auditActionRevokeFutureDesc")}
            </p>
          </div>
          <div className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/20 p-3">
            <span className="text-xs font-semibold text-foreground">
              {t("settings.auditActionRollbackWritten")}
            </span>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t("settings.auditActionRollbackWrittenDesc")}
            </p>
          </div>
        </div>
      </SettingsGroup>
      <SecurityRuntimeSection />
      <AuditLogsSection />
    </div>
  );
}
