export const title = "Inkade Offline Sync Protocol (Bootstrap, Push, Pull, CVR)";

export const state = (v) => {
  if (v.pc === "boot_hot") return "Bootstrapping (hot stage)";
  if (v.pc === "boot_full") return "Bootstrapping (full stage)";
  if (v.pc === "pushing") {
    if (v.cBootComplete && v.cEpoch === v.srvEpoch && v.srvGapRevoked && v.cLastSeq >= v.srvSeq && v.cHasGapDoc) {
      return "Bootstrap done with revoked gap doc";
    }
    if (v.cBootComplete && v.cEpoch === 2 && v.cHasE1Phantom) {
      return "Bootstrap done with epoch-1 phantom";
    }
    if (v.cBootComplete && v.cScope === "narrow" && v.cHasD2) {
      return "Bootstrap done with revoked-space doc";
    }
    return v.cOutbox ? "Pushing offline edits" : "Starting sync cycle";
  }
  if (v.pc === "pull_delta") return "Pulling delta pages";
  if (v.pc === "pull_cvr") return "Reconciling scope via CVR";
  if (v.cBootComplete && v.cEpoch === v.srvEpoch && v.srvGapRevoked && v.cLastSeq >= v.srvSeq && v.cHasGapDoc) {
    return "Synced past gap revocation with phantom";
  }
  if (v.cBootComplete && v.cEpoch === 2 && v.cHasE1Phantom) {
    return "Synced at epoch 2 with epoch-1 phantom";
  }
  if (v.cBootComplete && v.srvScope === "narrow" && v.cScope === "narrow" && v.cHasD2) {
    return "Synced in narrow scope with revoked doc";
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
    case "ServerShrinkScope": return "admin revokes space";
    case "ServerRevokeDocInBootstrapGap": return "doc revoked during bootstrap gap";
    case "ClientQueueOfflineEdit": return "user edits offline";
    case "CapturePreCvrDeltaPage": return "network delays delta page";
    case "BootstrapHotStep": return "hot bootstrap finishes";
    case "BootstrapFullStep":
      if (to.pc === "boot_hot") return "stage drift detected, reset bootstrap";
      return "full bootstrap finishes";
    case "StartSyncCycle": return "sync cycle starts";
    case "PushPhaseSkipEmpty": return "outbox is empty";
    case "PushPhaseCommit": return "push commits (preserves local epoch on drift)";
    case "PullDeltaLive":
      if (to.pc === "boot_hot") return "server demands rebootstrap";
      if (to.pc === "pull_cvr") return "scope changed, start CVR";
      return "delta pull finishes";
    case "PullDeltaReceiveStale":
      if (to.pc === "pull_cvr") return "stale delta triggers CVR";
      return "delayed delta checked";
    case "PullCvrStep":
      if (to.pc === "boot_hot") return "CVR hits epoch mismatch, reset";
      return "CVR cleans revoked docs";
    default: return action;
  }
};
