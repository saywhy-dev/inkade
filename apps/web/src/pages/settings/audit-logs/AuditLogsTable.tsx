import type { AuditDecision, AuditLogRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@inkade/ui";
import type React from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import { AUDIT_DECISIONS } from "@inkade/core";

export interface AuditLogsTableProps {
  readonly logs: readonly AuditLogRecord[];
  readonly decisionLabels: Readonly<Record<AuditDecision, string>>;
}

export function AuditLogsTable({
  logs,
  decisionLabels,
}: AuditLogsTableProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("settings.auditColDecision")}</TableHead>
          <TableHead>{t("settings.auditColTransport")}</TableHead>
          <TableHead>{t("settings.auditColPrincipal")}</TableHead>
          <TableHead>{t("settings.auditColAction")}</TableHead>
          <TableHead>{t("settings.auditColDetail")}</TableHead>
          <TableHead>{t("settings.auditColTime")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {logs.map((entry) => (
          <TableRow key={entry.id}>
            <TableCell>
              <Badge
                size="sm"
                variant={
                  entry.decision === AUDIT_DECISIONS.byKey.Allowed
                    ? "success"
                    : entry.decision === AUDIT_DECISIONS.byKey.Denied
                      ? "error"
                      : "warning"
                }
              >
                {decisionLabels[entry.decision]}
              </Badge>
            </TableCell>
            <TableCell>
              <Badge size="sm" variant="outline">
                <span className="font-mono uppercase">{entry.transport}</span>
              </Badge>
            </TableCell>
            <TableCell className="text-xs">{entry.tokenName ?? entry.principalKind}</TableCell>
            <TableCell>
              <div className="flex flex-col gap-0.5">
                <code className="font-mono text-xs font-medium text-foreground">
                  {entry.action}
                </code>
                <span className="max-w-44 truncate font-mono text-[11px] text-muted-foreground">
                  {entry.resource}
                </span>
              </div>
            </TableCell>
            <TableCell className="max-w-52 truncate whitespace-normal text-xs text-muted-foreground">
              {entry.reason ?? entry.summary ?? "—"}
            </TableCell>
            <TableCell className="font-mono text-[11px] text-muted-foreground">
              {formatTimestamp(entry.createdAt, { variant: "local-seconds" })}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
