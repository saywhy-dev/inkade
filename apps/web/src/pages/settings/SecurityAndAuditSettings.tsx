import { useInkadeTranslation } from "@inkade/i18n";
import { SettingsSectionHeader } from "@inkade/ui";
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
      <SecurityRuntimeSection />
      <AuditLogsSection />
    </div>
  );
}
