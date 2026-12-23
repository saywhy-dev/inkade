export const title =
  "Inkade Sync V4 Protocol (D5 Guard, Schema Regression, 413/GROUP_ABORTED, Bounded CVR Restarts, Custom Roots)";

export const state = (v) => {
  if (v.cProtocolBlocked) return "Blocked fail-closed (D5)";
  const scopeNarrowed = v.cScope && v.cScope !== "none" && v.cScope !== "wide";
  const srvNarrowed = v.srvScope && v.srvScope !== "wide";
  if (v.pc === "boot_hot") return "Bootstrapping (hot stage)";
  if (v.pc === "boot_full") return "Bootstrapping (full stage)";
  if (v.pc === "pushing") {
    if (v.cBootComplete && v.cEpoch === v.srvEpoch && v.srvGapRevoked && v.cLastSeq >= v.srvSeq && v.cHasGapDoc) {
      return "Bootstrap done with revoked gap entity";
    }
    if (v.cBootComplete && v.cEpoch === 2 && v.cHasE1Phantom) {
      return "Bootstrap done with epoch-1 phantom";
    }
    if (v.cBootComplete && scopeNarrowed && v.cScopedReplica.length > 0) {
      return "Bootstrap done with revoked scoped entities";
    }
    if (v.cBootComplete && v.cScope === "trust_narrow" && v.cHasLowTrustComment) {
      return "Bootstrap done with leaked low-trust child comment";
    }
    return v.cOutbox ? "Pushing offline edits" : "Starting sync cycle";
  }
  if (v.pc === "pull_delta") return "Pulling delta pages";
  if (v.pc === "pull_cvr_p1") return "Reconciling CVR roots (page 1)";
  if (v.pc === "pull_cvr_p2") return "Reconciling CVR roots (page 2 + custom:item)";
  if (v.pc === "checksum") return "Verifying checksum buckets";
  if (v.cBootComplete && v.cEpoch === v.srvEpoch && v.srvGapRevoked && v.cLastSeq >= v.srvSeq && v.cHasGapDoc) {
    return "Synced past gap revocation with phantom";
  }
  if (v.cBootComplete && v.cEpoch === 2 && v.cHasE1Phantom) {
    return "Synced at epoch 2 with epoch-1 phantom";
  }
  if (v.cBootComplete && srvNarrowed && v.cScope === v.srvScope && v.cScopedReplica.length > 0) {
    return "Synced in narrowed scope with revoked entities";
  }
  if (v.cBootComplete && v.srvScope === "trust_narrow" && v.cScope === "trust_narrow" && v.cHasLowTrustComment) {
    return "Synced with leaked low-trust child comment";
  }
  return v.cOutbox ? "Idle with pending offline edit" : "Idle (synced)";
};

export const group = (v) => {
  if (v.cProtocolBlocked) return "Blocked";
  if (v.pc === "boot_hot" || v.pc === "boot_full") return "Bootstrap";
  if (v.pc === "pushing") return "Push";
  if (v.pc === "pull_delta" || v.pc === "pull_cvr_p1" || v.pc === "pull_cvr_p2") return "Pull and CVR";
  if (v.pc === "checksum") return "Checksum";
  return "Idle";
};

export const colors = {
  Blocked: "pink",
  Bootstrap: "blue",
  Push: "orange",
  "Pull and CVR": "teal",
  Checksum: "yellow",
  Idle: "purple",
};

export const step = (action, from, to) => {
  switch (action) {
    case "ServerRotateEpoch": return "server rotates sync epoch";
    case "ServerShrinkScope": return "admin narrows space scope";
    case "ServerRevokeTagScope": return "admin revokes tagAllowlist scope (rebootstrap required)";
    case "ServerRevokeTrustScope": return "admin narrows allowedTrustTiers scope (rebootstrap required)";
    case "ServerCreateType": return "admin creates dynamic custom:* type (workspaceSchemaVersion++)";
    case "ServerDeleteType": return "admin deletes dynamic custom:* type (workspaceSchemaVersion++)";
    case "ServerRegressSchema": return "server workspaceSchemaVersion regresses";
    case "ServerSwitchProtocolTo3": return "server switches wire protocolVersion to legacy 3";
    case "ServerSwitchProtocolTo5": return "server switches wire protocolVersion to future 5";
    case "ServerAlignProtocolTo4": return "server aligns wire protocolVersion back to 4";
    case "ServerBumpManifest": return "server deploys changed manifest hash";
    case "ServerAlignManifest": return "server manifest hash aligns with client";
    case "ServerRevokeDocInBootstrapGap": return "entity revoked during bootstrap gap";
    case "ClientQueueOfflineEdit": return "user edits offline";
    case "CapturePreCvrDeltaPage": return "network delays delta page";
    case "QueuePartATiny413": return "partition A queues <16 KiB request hitting HTTP 413";
    case "PushRetainTiny413A": return "tiny HTTP 413 retained in outbox for retry";
    case "PushGroupAbortedA": return "atomic group rolls back sibling with GROUP_ABORTED";
    case "PushRequeueGroupAbortedA": return "GROUP_ABORTED sibling re-queued without blocking partB";
    case "BootstrapHotStep":
      if (to.cProtocolBlocked) return "hot bootstrap hits protocol/schema mismatch, D5 blocked";
      if (to.pc === "boot_hot") return "manifest mismatch or trust reset, self-heal reset";
      return "hot bootstrap finishes";
    case "BootstrapFullStep":
      if (to.cProtocolBlocked) return "full bootstrap hits protocol/schema mismatch, D5 blocked";
      if (to.pc === "boot_hot") return "stage drift/manifest mismatch/trust reset, reset bootstrap";
      return "full bootstrap finishes";
    case "StartSyncCycle": return "sync cycle starts";
    case "PushPhaseSkipEmpty": return "outbox is empty";
    case "PushPhaseCommit":
      if (to.cProtocolBlocked) return "push hits protocol/schema mismatch, D5 blocked";
      if (to.pc === "boot_hot") return "push hits manifest mismatch, self-heal reset";
      return "push commits (preserves local epoch on drift)";
    case "PullDeltaLive":
      if (to.cProtocolBlocked) return "delta pull hits protocol/schema mismatch, D5 blocked";
      if (to.pc === "boot_hot") return "rebootstrap (epoch/tag/trust/manifest) self-heal reset";
      if (to.pc === "pull_cvr_p1") return "scope changed, start multi-page CVR";
      return "delta pull finishes, entering checksum verify";
    case "PullDeltaReceiveStale":
      if (to.pc === "pull_cvr_p1") return "stale delta triggers multi-page CVR";
      return "delayed delta checked";
    case "PullCvrPage1":
      if (to.cProtocolBlocked) return "CVR page 1 hits protocol/schema mismatch, D5 blocked";
      if (to.pc === "boot_hot") return "CVR page 1 hits epoch/tag/trust/manifest mismatch, reset";
      return "CVR page 1 purges space/project roots without committing scope";
    case "PullCvrAbortMidway":
      return "network disconnect aborts CVR before page 2 commits";
    case "PullCvrPage2":
      if (to.cProtocolBlocked) return "CVR page 2 hits protocol/schema mismatch, D5 blocked";
      if (to.pc === "boot_hot") return "CVR page 2 detects epoch/scope/tag/trust/manifest drift, reset";
      return to.pc === "idle"
        ? "CVR final page stops at bounded pull restart limit (3)"
        : "CVR final page restarts delta pull from authoritative watermark";
    case "ChecksumProbeStaleSkip":
      return "checksum probe returns stale or clean, skips repair until next pull";
    case "ChecksumProbeEpochReset":
      return "checksum probe detects syncEpoch change, resets replica";
    case "ChecksumRepairDriftedBucket":
      if (to.cProtocolBlocked) return "bucket repair hits protocol/schema mismatch, D5 blocked";
      if (to.pc === "boot_hot") return "bucket repair pull detects drift/trust/manifest mismatch, reset";
      return "drifted bucket repair completes cleanly";
    default: return action;
  }
};
