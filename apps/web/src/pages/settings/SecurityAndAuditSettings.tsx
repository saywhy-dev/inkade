import { useInkadeTranslation } from "@inkade/i18n";
import { SettingsSectionHeader } from "@inkade/ui";
import type React from "react";
import { AuditLogsSettings } from "./AuditLogsSettings.tsx";
import { SecuritySettings } from "./SecuritySettings.tsx";

export function SecurityAndAuditSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-col gap-8">
      <SettingsSectionHeader
        description={t("settings.sectionSecurityAuditDesc")}
        title={t("settings.sectionSecurityAuditLabel")}
      />
      <SecuritySettings embedded />
      <AuditLogsSettings embedded />
    </div>
  );
}
