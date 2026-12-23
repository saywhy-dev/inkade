import {
  formatLifecycleError,
  nowIsoFrom,
  type CollectInspectionOptions,
} from "./session-lifecycle-escape-core.ts";
import type {
  NamespaceInspectionResult,
  PlatformSessionAdapter,
  SessionExitNamespaceRisk,
  SessionExitRiskReport,
  SessionExitRiskTotals,
  SupplementalInspectionResult,
} from "./session-lifecycle-types.ts";

export {
  formatLifecycleError,
  isExactSameIdentityState,
  isSameIdentity,
  matchesAuthIdentity,
  nowIsoFrom,
  runWithBoundedTimeout,
  SessionExitExportError,
  type CollectInspectionOptions,
} from "./session-lifecycle-escape-core.ts";
export {
  buildAndVerifyIsolatedDraftArchive,
  executeVerifiedBackupExport,
  type EscapeBundleEntry,
} from "./session-lifecycle-escape-zip.ts";
export {
  executePhysicalNamespacePurge,
  isEligibleOwnerStandaloneDraft,
  isolateStandalonePersonalDraftsWithAdapter,
  preserveIsolatedOwnerEscapeBundleWithAdapter,
  type DraftIsolationOutcome,
} from "./session-lifecycle-escape-isolation.ts";

function normalizeNamespaceRisk(risk: NamespaceInspectionResult): SessionExitNamespaceRisk {
  const blockedDependencies = risk.blockedDependencies ?? 0;
  const total =
    risk.pending +
    risk.conflicts +
    risk.deadLetters +
    risk.attachments +
    risk.mergeReviews +
    blockedDependencies;
  return {
    namespace: risk.namespace,
    pending: risk.pending,
    conflicts: risk.conflicts,
    deadLetters: risk.deadLetters,
    attachments: risk.attachments,
    mergeReviews: risk.mergeReviews,
    blockedDependencies,
    total,
  };
}

function buildBlockedInspectionReport(
  checkedAt: string,
  generation: number,
  namespaces: readonly SessionExitNamespaceRisk[],
  failedNamespaces: readonly string[],
  supplemental: SupplementalInspectionResult,
  inspectionErrors: number,
  errorMessages: readonly string[],
  syncError?: string,
): SessionExitRiskReport {
  const sum = namespaces.reduce(
    (acc, n) => ({
      pending: acc.pending + n.pending,
      conflicts: acc.conflicts + n.conflicts,
      deadLetters: acc.deadLetters + n.deadLetters,
      attachments: acc.attachments + n.attachments,
      mergeReviews: acc.mergeReviews + n.mergeReviews,
      blockedDependencies: acc.blockedDependencies + n.blockedDependencies,
    }),
    { pending: 0, conflicts: 0, deadLetters: 0, attachments: 0, mergeReviews: 0, blockedDependencies: 0 },
  );
  const all =
    sum.pending +
    sum.conflicts +
    sum.deadLetters +
    sum.attachments +
    sum.mergeReviews +
    sum.blockedDependencies +
    supplemental.localDrafts +
    supplemental.createQueueItems +
    inspectionErrors;
  const totals: SessionExitRiskTotals = {
    ...sum,
    localDrafts: supplemental.localDrafts,
    createQueueItems: supplemental.createQueueItems,
    inspectionErrors,
    all,
  };
  const nsSig = [...namespaces]
    .sort((a, b) => a.namespace.localeCompare(b.namespace))
    .map(
      (ns) =>
        `${ns.namespace}:${ns.pending},${ns.conflicts},${ns.deadLetters},${ns.attachments},${ns.mergeReviews},${ns.blockedDependencies}`,
    )
    .join("|");
  return {
    checkedAt,
    generation,
    namespaces,
    failedNamespaces,
    totals,
    blocked: all > 0 || Boolean(syncError),
    fingerprint: `${nsSig}#d=${totals.localDrafts},q=${totals.createQueueItems},e=${totals.inspectionErrors}`,
    ...(syncError ? { syncError } : {}),
    ...(errorMessages.length > 0 ? { inspectionErrorMessages: errorMessages } : {}),
  };
}

export async function collectInspectionReportWithAdapter(
  adapter: PlatformSessionAdapter,
  gen: number,
  options?: CollectInspectionOptions,
): Promise<SessionExitRiskReport> {
  let inspectionErrors = 0;
  const errorMessages: string[] = [];

  if (options?.flushDrafts !== false) {
    try {
      await adapter.flushAllDrafts();
    } catch (error) {
      inspectionErrors += 1;
      errorMessages.push(`flushAllDrafts failed: ${formatLifecycleError(error)}`);
    }
  }

  let targetNamespaces: readonly string[] = [];
  if (options?.namespacesOverride) {
    targetNamespaces = options.namespacesOverride;
  } else {
    try {
      targetNamespaces = await adapter.listNamespaces();
    } catch (error) {
      inspectionErrors += 1;
      errorMessages.push(`listNamespaces failed: ${formatLifecycleError(error)}`);
    }
  }

  const riskList: SessionExitNamespaceRisk[] = [];
  const failedNamespaces: string[] = [];
  for (const ns of targetNamespaces) {
    try {
      riskList.push(normalizeNamespaceRisk(await adapter.inspectNamespace(ns)));
    } catch (error) {
      inspectionErrors += 1;
      failedNamespaces.push(ns);
      errorMessages.push(`inspectNamespace(${ns}) failed: ${formatLifecycleError(error)}`);
    }
  }

  let supplemental: SupplementalInspectionResult = { localDrafts: 0, createQueueItems: 0 };
  if (options?.includeSupplemental !== false && adapter.inspectSupplementalDraftsAndCreateQueues) {
    try {
      supplemental = await adapter.inspectSupplementalDraftsAndCreateQueues();
    } catch (error) {
      inspectionErrors += 1;
      errorMessages.push(`inspectSupplemental failed: ${formatLifecycleError(error)}`);
    }
  }

  return buildBlockedInspectionReport(
    nowIsoFrom(adapter),
    gen,
    riskList,
    failedNamespaces,
    supplemental,
    inspectionErrors,
    errorMessages,
    options?.syncError,
  );
}
