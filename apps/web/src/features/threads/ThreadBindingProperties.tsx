import { formatAdeKindLabel } from "@inkade/editor/core";
import type { AdeThreadBinding, AdeThreadStatus } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChevronDownIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatTimestamp } from "../shell/dates.ts";
import {
  getBindingHeadingSlug,
  getBindingNodeId,
  getBindingQuote,
} from "./thread-projections.ts";

const THREAD_STATUS_DETAILS: Readonly<
  Record<
    AdeThreadStatus,
    {
      readonly headingKey:
        | "threads.groupWaitingHeading"
        | "threads.groupRunningHeading"
        | "threads.groupQueuedHeading"
        | "threads.groupCompletedHeading"
        | "threads.groupFailedHeading"
        | "threads.groupArchivedHeading"
        | "threads.groupCanceledHeading"
        | "threads.groupExpiredHeading";
      readonly descKey:
        | "threads.groupWaitingDesc"
        | "threads.groupRunningDesc"
        | "threads.groupQueuedDesc"
        | "threads.groupCompletedDesc"
        | "threads.groupFailedDesc"
        | "threads.groupArchivedDesc"
        | "threads.groupCanceledDesc"
        | "threads.groupExpiredDesc";
    }
  >
> = {
  waiting_input: { headingKey: "threads.groupWaitingHeading", descKey: "threads.groupWaitingDesc" },
  running: { headingKey: "threads.groupRunningHeading", descKey: "threads.groupRunningDesc" },
  queued: { headingKey: "threads.groupQueuedHeading", descKey: "threads.groupQueuedDesc" },
  completed: { headingKey: "threads.groupCompletedHeading", descKey: "threads.groupCompletedDesc" },
  failed: { headingKey: "threads.groupFailedHeading", descKey: "threads.groupFailedDesc" },
  archived: { headingKey: "threads.groupArchivedHeading", descKey: "threads.groupArchivedDesc" },
  canceled: { headingKey: "threads.groupCanceledHeading", descKey: "threads.groupCanceledDesc" },
  expired: { headingKey: "threads.groupExpiredHeading", descKey: "threads.groupExpiredDesc" },
};

function maskOpaqueNodeId(nodeId: string): string {
  const stripped = nodeId.replace(/^nod_/, "");
  const tail = stripped.slice(-4);
  return tail ? `••••${tail}` : "••••";
}

export function formatBoundTargetDisplay(
  binding: Pick<AdeThreadBinding, "target" | "targetTitle" | "anchor">,
  targetTitle?: string,
): string {
  const title = (targetTitle ?? binding.targetTitle ?? "").trim();
  const headingSlug = getBindingHeadingSlug(binding);
  const quote = getBindingQuote(binding);
  const nodeId = getBindingNodeId(binding);
  if (headingSlug) {
    return title ? `${title} · #${headingSlug}` : `#${headingSlug}`;
  }
  if (quote) {
    const compact = quote.length > 48 ? `${quote.slice(0, 48)}…` : quote;
    return title ? `${title} · “${compact}”` : `“${compact}”`;
  }
  if (nodeId) {
    return title || maskOpaqueNodeId(nodeId);
  }
  return title || `${binding.target.entityType}:${binding.target.entityId}`;
}

export function ThreadBindingProperties({
  binding,
  documentTitle,
}: {
  readonly binding: AdeThreadBinding;
  readonly documentTitle?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const statusDetail = THREAD_STATUS_DETAILS[binding.status];
  const boundTargetLabel = formatBoundTargetDisplay(binding, documentTitle);
  const rows: (readonly [string, string])[] = [
    [t(statusDetail.headingKey), t(statusDetail.descKey)],
    [t("threads.propHost"), formatAdeKindLabel(binding.adeKind, t)],
    [t("threads.propExternalId"), binding.externalThreadId],
    [t("threads.propNode"), boundTargetLabel],
  ];
  if (binding.externalWorkspaceId) {
    rows.push([t("threads.propWorkspace"), binding.externalWorkspaceId]);
  }
  rows.push(
    [t("threads.propCreated"), formatTimestamp(binding.createdAt, { variant: "local-short" })],
    [t("threads.propSynced"), formatTimestamp(binding.lastSyncedAt, { variant: "local-short" })],
  );
  if (binding.cancelRequestedAt) {
    rows.push([t("threads.cancelRequested"), formatTimestamp(binding.cancelRequestedAt, { variant: "local-short" })]);
  }
  if (binding.leaseExpiresAt) {
    rows.push([t("threads.leaseExpires"), formatTimestamp(binding.leaseExpiresAt, { variant: "local-short" })]);
  }

  return (
    <details
      className="group border-t border-[var(--inkade-divider)] pt-4"
      data-slot="thread-binding-properties"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <span>{t("threads.runtimeDetails")}</span>
        <ChevronDownIcon
          aria-hidden="true"
          className="size-3 transition-transform duration-[var(--duration-micro)] group-open:rotate-180"
        />
      </summary>
      <dl className="mt-2 flex flex-col gap-1.5">
        {rows.map(([label, value]) => (
          <div className="flex items-baseline gap-3 text-xs" key={label}>
            <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
            <dd className="min-w-0 truncate font-mono text-[11px] text-foreground/90">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
