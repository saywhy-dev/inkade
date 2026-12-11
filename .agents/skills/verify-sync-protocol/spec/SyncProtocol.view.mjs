export const title = "Inkade V2 Offline Sync Protocol (Registry CVR, Manifest Guard, Bootstrap, Push, Pull)";

export const state = (v) => {
  if (v.pc === "boot_hot") return "Bootstrapping (hot stage)";
  if (v.pc === "boot_full") return "Bootstrapping (full stage)";
  if (v.pc === "pushing") {
    if (v.cBootComplete && v.cEpoch === v.srvEpoch && v.srvGapRevoked && v.cLastSeq >= v.srvSeq && v.cHasGapDoc) {
      return "Bootstrap done with revoked gap entity";
    }
    if (v.cBootComplete && v.cEpoch === 2 && v.cHasE1Phantom) {
      return "Bootstrap done with epoch-1 phantom";
    }
    if (v.cBootComplete && v.cScope === "narrow" && v.cScopedReplica.length > 0) {
      return "Bootstrap done with revoked scoped entities";
    }
    return v.cOutbox ? "Pushing offline edits" : "Starting sync cycle";
  }
  if (v.pc === "pull_delta") return "Pulling delta pages";
  if (v.pc === "pull_cvr_p1") return "Reconciling CVR roots (page 1)";
  if (v.pc === "pull_cvr_p2") return "Reconciling CVR roots (page 2)";
  if (v.pc === "checksum") return "Verifying checksum buckets";
  if (v.cBootComplete && v.cEpoch === v.srvEpoch && v.srvGapRevoked && v.cLastSeq >= v.srvSeq && v.cHasGapDoc) {
    return "Synced past gap revocation with phantom";
  }
  if (v.cBootComplete && v.cEpoch === 2 && v.cHasE1Phantom) {
    return "Synced at epoch 2 with epoch-1 phantom";
  }
  if (v.cBootComplete && v.srvScope === "narrow" && v.cScope === "narrow" && v.cScopedReplica.length > 0) {
    return "Synced in narrow scope with revoked entities";
  }
  return v.cOutbox ? "Idle with pending offline edit" : "Idle (synced)";
};

export const group = (v) => {
  if (v.pc === "boot_hot" || v.pc === "boot_full") return "Bootstrap";
  if (v.pc === "pushing") return "Push";
  if (v.pc === "pull_delta" || v.pc === "pull_cvr_p1" || v.pc === "pull_cvr_p2") return "Pull and CVR";
  if (v.pc === "checksum") return "Checksum";
  return "Idle";
};

export const colors = {
  Bootstrap: "blue",
  Push: "orange",
  "Pull and CVR": "teal",
  Checksum: "yellow",
  Idle: "purple",
};

export const step = (action, from, to) => {
  switch (action) {
    case "ServerRotateEpoch": return "server rotates sync epoch";
    case "ServerShrinkScope": return "admin narrows token scope";
    case "ServerBumpManifest": return "server deploys changed manifest hash";
    case "ServerAlignManifest": return "server manifest hash aligns with client";
    case "ServerRevokeDocInBootstrapGap": return "entity revoked during bootstrap gap";
    case "ClientQueueOfflineEdit": return "user edits offline";
    case "CapturePreCvrDeltaPage": return "network delays delta page";
    case "BootstrapHotStep":
      if (to.pc === "boot_hot") return "manifest mismatch, self-heal reset";
      return "hot bootstrap finishes";
    case "BootstrapFullStep":
      if (to.pc === "boot_hot") return "stage drift/manifest mismatch, reset bootstrap";
      return "full bootstrap finishes";
    case "StartSyncCycle": return "sync cycle starts";
    case "PushPhaseSkipEmpty": return "outbox is empty";
    case "PushPhaseCommit":
      if (to.pc === "boot_hot") return "push hits manifest mismatch, self-heal reset";
      return "push commits (preserves local epoch on drift)";
    case "PullDeltaLive":
      if (to.pc === "boot_hot") return "rebootstrap or manifest/epoch self-heal reset";
      if (to.pc === "pull_cvr_p1") return "scope changed, start multi-page CVR";
      return "delta pull finishes, entering checksum verify";
    case "PullDeltaReceiveStale":
      if (to.pc === "pull_cvr_p1") return "stale delta triggers multi-page CVR";
      return "delayed delta checked";
    case "PullCvrPage1":
      if (to.pc === "boot_hot") return "CVR page 1 hits epoch/manifest mismatch, reset";
      return "CVR page 1 purges space/project roots without committing scope";
    case "PullCvrAbortMidway":
      return "network disconnect aborts CVR before page 2 commits";
    case "PullCvrPage2":
      if (to.pc === "boot_hot") return "CVR page 2 detects epoch/scope/manifest drift, reset";
      return "CVR final page commits scope & epoch with cascade cleanup";
    case "ChecksumProbeStaleSkip":
      return "checksum probe returns stale or clean, skips repair until next pull";
    case "ChecksumProbeEpochReset":
      return "checksum probe detects syncEpoch change, resets replica";
    case "ChecksumRepairDriftedBucket":
      if (to.pc === "boot_hot") return "bucket repair pull detects epoch/scope/manifest drift, reset";
      return "drifted bucket repair completes cleanly";
    default: return action;
  }
};
