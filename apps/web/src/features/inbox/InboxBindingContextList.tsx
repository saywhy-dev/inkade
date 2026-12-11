import type { AdeThreadBinding, AdeThreadStatus } from "@inkade/core";
import { formatAdeKindLabel } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { formatTimestamp } from "../shell/dates.ts";

const OUTCOME_STATUS_DETAILS: Readonly<
  Record<
    AdeThreadStatus,
    {
      readonly headingKey:
        | "threads.groupWaitingHeading"
        | "threads.groupRunningHeading"
        | "threads.groupQueuedHeading"
        | "threads.groupCompletedHeading"
        | "threads.groupFailedHeading"
        | "threads.groupArchivedHeading";
      readonly descKey:
        | "threads.groupWaitingDesc"
        | "threads.groupRunningDesc"
        | "threads.groupQueuedDesc"
        | "threads.groupCompletedDesc"
        | "threads.groupFailedDesc"
        | "threads.groupArchivedDesc";
    }
  >
> = {
  waiting_input: { headingKey: "threads.groupWaitingHeading", descKey: "threads.groupWaitingDesc" },
  running: { headingKey: "threads.groupRunningHeading", descKey: "threads.groupRunningDesc" },
  queued: { headingKey: "threads.groupQueuedHeading", descKey: "threads.groupQueuedDesc" },
  completed: { headingKey: "threads.groupCompletedHeading", descKey: "threads.groupCompletedDesc" },
  failed: { headingKey: "threads.groupFailedHeading", descKey: "threads.groupFailedDesc" },
  archived: { headingKey: "threads.groupArchivedHeading", descKey: "threads.groupArchivedDesc" },
};

function maskNodeIdentifier(nodeId: string): string {
  const tail = nodeId.replace(/^nod_/, "").slice(-4);
  return tail ? `••••${tail}` : "••••";
}

function formatInboxBoundTargetLabel(
  binding: Pick<AdeThreadBinding, "nodeId" | "selectionAnchor" | "documentTitle">,
  documentTitle?: string,
): string {
  const title = (documentTitle ?? binding.documentTitle ?? "").trim();
  const headingSlug = binding.selectionAnchor?.headingSlug?.trim();
  const quote = binding.selectionAnchor?.quote?.trim();
  if (headingSlug) {
    return title ? `${title} · #${headingSlug}` : `#${headingSlug}`;
  }
  if (quote) {
    const compact = quote.length > 48 ? `${quote.slice(0, 48)}…` : quote;
    return title ? `${title} · “${compact}”` : `“${compact}”`;
  }
  if (binding.nodeId) {
    return title || maskNodeIdentifier(binding.nodeId);
  }
  return "—";
}

/** Displays thread context metadata inside Inbox detail views without exposing raw `nod_*` identifiers. */
export function InboxBindingContextList({
  binding,
  documentTitle,
}: {
  readonly binding: AdeThreadBinding;
  readonly documentTitle?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const statusDetail = OUTCOME_STATUS_DETAILS[binding.status];
  const rows: readonly (readonly [string, string])[] = [
    [t(statusDetail.headingKey), t(statusDetail.descKey)],
    [t("threads.propHost"), formatAdeKindLabel(binding.adeKind, t)],
    [t("threads.propExternalId"), binding.externalThreadId],
    [t("threads.propNode"), formatInboxBoundTargetLabel(binding, documentTitle)],
    [t("threads.propCreated"), formatTimestamp(binding.createdAt, { variant: "local-short" })],
    [t("threads.propSynced"), formatTimestamp(binding.lastSyncedAt, { variant: "local-short" })],
  ];

  return (
    <div className="rounded-lg border border-border/70 bg-card/70 px-4 py-3 text-xs">
      <div className="mb-2 text-[11px] font-semibold text-muted-foreground">
        {t("threads.propertiesTitle")}
      </div>
      <dl className="grid grid-cols-1 gap-y-1.5 sm:grid-cols-[11rem_1fr] sm:gap-x-3">
        {rows.map(([label, value]) => (
          <div className="contents" key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-all font-mono text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
