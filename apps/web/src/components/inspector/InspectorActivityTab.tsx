import type { AdeThreadBinding, AuditLogRecord, DocumentRevision } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@inkade/ui";

export interface InspectorActivityTabProps {
  readonly auditLogs: readonly AuditLogRecord[];
  readonly auditPending: boolean;
  readonly bindings: readonly AdeThreadBinding[];
  readonly onRetry: () => void;
  readonly revisions: readonly DocumentRevision[];
}

type ActivityKind = "revision" | "thread" | "audit";

interface ActivityRow {
  readonly id: string;
  readonly at: string;
  readonly kind: ActivityKind;
  readonly title: string;
  readonly detail: string | null;
}

function formatActivityTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso.slice(0, 10);
  return new Date(ts).toISOString().slice(5, 16).replace("T", " ");
}

export function InspectorActivityTab({
  auditLogs,
  auditPending,
  bindings,
  onRetry,
  revisions,
}: InspectorActivityTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const statusLabels: Readonly<Record<string, string>> = {
    queued: t("common.statusQueued"),
    running: t("common.statusRunning"),
    waiting_input: t("common.statusWaitingInput"),
    completed: t("common.statusCompleted"),
    failed: t("common.statusFailed"),
    archived: t("common.statusArchived"),
  };

  const rows: ActivityRow[] = [
    ...revisions.map((revision) => ({
      id: `rev:${revision.id}`,
      at: revision.createdAt,
      kind: "revision" as const,
      title: t("inspector.activityRevision", { version: String(revision.version) }),
      detail: revision.changeSummary || revision.actorType,
    })),
    ...bindings.map((binding) => ({
      id: `thr:${binding.id}`,
      at: binding.lastSyncedAt || binding.createdAt,
      kind: "thread" as const,
      title: t("inspector.activityThread", { title: binding.title }),
      detail: [binding.adeKind, statusLabels[binding.status] ?? binding.status]
        .filter(Boolean)
        .join(" · "),
    })),
    ...auditLogs.map((entry) => ({
      id: `aud:${entry.id}`,
      at: entry.createdAt,
      kind: "audit" as const,
      title: entry.summary || entry.action,
      detail: [entry.principalKind, entry.decision, entry.resource].filter(Boolean).join(" · "),
    })),
  ]
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, 80);

  if (rows.length === 0) {
    return auditPending ? (
      <p className="px-1 text-xs text-muted-foreground">{t("common.loading")}</p>
    ) : (
      <Empty className="py-6" density="compact">
        <EmptyHeader>
          <EmptyTitle>{t("inspector.activityEmptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("inspector.activityEmptyDesc")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const kindLabel: Readonly<Record<ActivityKind, string>> = {
    revision: t("inspector.activityKindRevision"),
    thread: t("inspector.activityKindThread"),
    audit: t("inspector.activityKindAudit"),
  };

  return (
    <div className="flex flex-col gap-2.5" data-slot="inspector-activity">
      <div className="flex justify-end">
        <Button onClick={onRetry} size="xs" variant="ghost">
          {t("common.retry")}
        </Button>
      </div>
      <ol className="flex flex-col gap-2">
        {rows.map((row) => (
          <li className="flex flex-col gap-0.5 border-l border-border/70 pl-3" key={row.id}>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                {formatActivityTime(row.at)}
              </span>
              <Badge size="sm" variant="outline">
                {kindLabel[row.kind]}
              </Badge>
            </div>
            <p className="text-xs leading-snug text-foreground break-words">{row.title}</p>
            {row.detail ? (
              <p className="text-[11px] leading-snug text-muted-foreground break-words">
                {row.detail}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
