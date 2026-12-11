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
  if (v.pc === "pull_cvr") return "Reconciling CVR roots";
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
  if (v.pc === "pull_delta" || v.pc === "pull_cvr") return "Pull and CVR";
  return "Idle";
};

export const colors = {
  Bootstrap: "blue",
  Push: "orange",
  "Pull and CVR": "teal",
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
    case "PushPhaseCommit": return "push commits (preserves local epoch on drift)";
    case "PullDeltaLive":
      if (to.pc === "boot_hot") return "rebootstrap or manifest/epoch self-heal reset";
      if (to.pc === "pull_cvr") return "scope changed, start CVR across all roots";
      return "delta pull finishes";
    case "PullDeltaReceiveStale":
      if (to.pc === "pull_cvr") return "stale delta triggers CVR";
      return "delayed delta checked";
    case "PullCvrStep":
      if (to.pc === "boot_hot") return "CVR hits epoch/manifest mismatch, reset";
      return "CVR + cascade closure cleans revoked entities";
    default: return action;
  }
};
