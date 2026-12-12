import type { zhCNDesktop } from "../zh-CN/desktop.ts";

type DeepStringRecord<T> = {
  readonly [K in keyof T]: T[K] extends string ? string : DeepStringRecord<T[K]>;
};

export const enUSDesktop: DeepStringRecord<typeof zhCNDesktop> = {
  desktop: {
    onboardingTitle: "Choose Desktop Workspace Mode",
    onboardingSubtitle:
      "Start immediately with the zero-setup local standalone server, or connect to your self-hosted Inkade server.",
    localModeTitle: "Local Standalone Mode (Zero Setup)",
    localModeDescription:
      "Runs an embedded local Sidecar and SQLite vault directly on this machine without external server setup.",
    remoteModeTitle: "Connect Self-Hosted Server",
    remoteModeDescription:
      "Connect to an existing self-hosted Inkade server for multi-device sync.",
    dataDirLabel: "Local Data Directory",
    dataDirPlaceholder: "Enter local data directory path (e.g. ~/.inkade/data)",
    checkDirAction: "Check Cloud Sync Risk",
    sidecarStatusRunning: "Sidecar running (port {{port}})",
    sidecarStatusStopped: "Sidecar stopped",
    sidecarStartAction: "Start Local Standalone",
    sidecarStopAction: "Stop Local Sidecar",
    cloudSyncBlockTitle: "Cloud-Synced Data Directory Blocked",
    cloudSyncBlockDescription:
      "Directory {{path}} resides inside {{provider}}. Concurrent SQLite and cloud-drive file syncing can corrupt data; please choose a non-synced local path.",
    remoteUrlLabel: "Server URL",
    remoteUrlPlaceholder: "https://notes.example.com",
    remoteConnectAction: "Connect Server",
    statusErrorPrefix: "Operation failed: {{message}}",
    sidecarStoppedUnexpectedly: "Local Sidecar stopped unexpectedly during startup.",

    migrationTitle: "Mode C Local-to-Remote Migration",
    migrationSubtitle:
      "Migrate or merge your local standalone Desktop vault into a self-hosted Inkade server.",
    migrationModeLabel: "Migration Strategy",
    modeBlankRemote: "Blank remote workspace",
    modeBlankRemoteHint:
      "Requires 0 user documents on target remote; preserves spaces, documents, and attachments verbatim.",
    preflightUnavailable: "The target server does not support migration preflight; upgrade the server.",
    preflightAction: "Preflight Target",
    preflightChecking: "Checking target…",
    preflightTrulyEmpty: "The target workspace is empty and ready for a blank migration.",
    preflightPristineSeeds:
      "The target contains only {{count}} unedited example documents ({{titles}}) and no user content.",
    preflightHasUserContent:
      "The target already has user content: {{documents}} documents, {{tasks}} tasks, {{projects}} projects. Choose merge mode or a different empty target.",
    clearPristineSeedsLabel: "Clear these unedited example documents and continue the blank migration",
    pristineSeedsBlockedHint:
      "The target contains only unedited example documents: preflight the target and explicitly authorize their removal, or use merge mode.",
    modeMergeExisting: "Merge into existing remote workspace",
    modeMergeExistingHint:
      "Automatically remaps workspaceId, reallocates colliding entity IDs, rewrites cross-references/attachment links, and merges Daily singletons.",
    remoteServerUrlLabel: "Target Server URL",
    remoteServerUrlPlaceholder: "https://inkade.example.com",
    remoteTokenLabel: "API Access Token",
    remoteTokenPlaceholder: "Enter access token with read/write scope",
    startMigrationAction: "Start Migration",
    resumeMigrationAction: "Resume from Checkpoint",
    migratingAction: "Migrating…",
    progressSummary: "{{phase}} ({{done}}/{{total}})",
    phasePullingLocal: "Pulling local entities",
    phaseInspectingRemote: "Inspecting remote workspace",
    phaseRemapping: "Remapping colliding IDs",
    phaseUploadingBlobs: "Uploading oversize markdown chunks",
    phasePushingEntities: "Pushing entities in causal tiers",
    phaseMigratingAttachments: "Migrating attachments",
    phaseComplete: "Migration complete",
    checkpointSavedHint:
      "Checkpoint saved {{attachments}} completed attachments and {{mutations}} mutations; you can resume safely without duplicates.",
    migrationCompleteTitle: "Migration Complete",
    summaryMigratedEntities: "Migrated entities: {{count}}",
    summaryRemappedIds: "Remapped IDs: {{count}}",
    summaryUploadedAttachments: "Uploaded attachments: {{count}}",
    summarySkippedAttachments: "Skipped completed attachments: {{count}}",

    mirrorTitle: "Scheduled Pure-Markdown Escape Mirror",
    mirrorSubtitle:
      "Periodically exports all active documents into local YAML-frontmatter Markdown files with incremental SHA-256 diffing.",
    mirrorEnableLabel: "Enable Scheduled Mirror",
    mirrorEnableDescription:
      "Rewrites only files whose SHA-256 changed and prunes deleted document files automatically.",
    mirrorIntervalLabel: "Mirror Interval",
    mirrorInterval5m: "Every 5 minutes",
    mirrorInterval15m: "Every 15 minutes",
    mirrorInterval30m: "Every 30 minutes",
    mirrorInterval60m: "Every 60 minutes",
    mirrorTargetDirLabel: "Target Mirror Folder",
    mirrorTargetDirPlaceholder: "Choose or enter Markdown mirror folder",
    mirrorLastRunLabel: "Last mirrored: {{timestamp}}",
    mirrorNeverRun: "Not mirrored yet",
    mirrorRunNowAction: "Mirror now",
    mirrorRunningAction: "Mirroring…",
    mirrorStatsSummary:
      "Last run processed {{count}} documents ({{written}} written, {{skipped}} unchanged)",
  },
};
