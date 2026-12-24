import type { zhCNDesktop } from "../zh-CN/desktop.ts";

type DeepStringRecord<T> = {
  readonly [K in keyof T]: T[K] extends string ? string : DeepStringRecord<T[K]>;
};

export const enUSDesktop: DeepStringRecord<typeof zhCNDesktop> = {
  desktop: {
    onboardingTitle: "Use Inkade on this computer",
    onboardingSubtitle:
      "Notes stay on this machine by default — one click and you are writing. Connect your own server later if you want sync.",
    localModeTitle: "On this computer (recommended)",
    localModeDescription:
      "Notes and attachments live on this machine and stay usable offline.",
    localModeHint: "No server or account setup needed — just press the button below.",
    remoteModeTitle: "Connect my server",
    remoteModeDescription:
      "Connect to the Inkade server you deploy yourself to read and write from web and mobile.",
    advancedDataTitle: "Advanced: note folder and cloud-drive risk",
    advancedDataHint: "The default folder is fine for almost everyone; expand only to move it.",
    dataDirLabel: "Note folder",
    dataDirPlaceholder: "Leave empty to use the default folder (e.g. ~/.inkade/data)",
    checkDirAction: "Check cloud-drive risk",
    localEngineRunning: "Local service running (port {{port}})",
    localEngineRunningCompact: "Local service running",
    localEngineStopped: "Local service not running",
    localStartAction: "Start using it locally",
    localStopAction: "Stop local service",
    cloudSyncBlockTitle: "This folder is synced by a cloud drive — pick another one",
    cloudSyncBlockDescription:
      "Folder {{path}} sits inside {{provider}}. A database written by both the cloud drive and Inkade can corrupt; choose a purely local folder.",
    remoteUrlLabel: "Server URL",
    remoteUrlPlaceholder: "https://notes.example.com",
    remoteConnectAction: "Connect server",
    statusErrorPrefix: "Operation failed: {{message}}",
    sidecarStoppedUnexpectedly: "The local service stopped unexpectedly during startup.",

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

    mirrorEscapeTitle: "Keep every note readable: a local Markdown folder",
    mirrorEscapeDesc:
      "Once enabled, Inkade writes each note as a plain .md file on your computer. If you ever stop using Inkade, the notes still open.",
    mirrorEscapeEnableAction: "Enable mirror",
    mirrorEscapeEnabledTitle: "Local Markdown mirror is on",
    mirrorChooseDirAction: "Choose folder",
    mirrorChooseDirHint: "The desktop app opens the system folder picker; the web build can only take a typed path or export a snapshot.",
    mirrorPickDirFailed: "Could not open the folder picker",
    mirrorTitle: "Scheduled Pure-Markdown Escape Mirror",
    mirrorSubtitle:
      "Periodically exports all active documents into local YAML-frontmatter Markdown files with incremental SHA-256 diffing.",
    mirrorEnableLabel: "Enable Scheduled Mirror",
    mirrorEnableDescription:
      "Rewrites only files whose SHA-256 changed and prunes only managed files whose hash is unchanged; externally edited files are always preserved.",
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
      "Last run processed {{count}} documents ({{written}} written, {{skipped}} unchanged, {{removed}} removed)",
    mirrorDesktopSchedulerNote:
      "The desktop app runs scheduling in a persistent app-level service: closing settings, changing pages, or restarting the app keeps the configured interval alive.",
    mirrorConflictCallout:
      "{{count}} files were modified outside Inkade: your edits were preserved, not overwritten or deleted.",
    mirrorWebTitle: "Markdown snapshot export",
    mirrorWebSubtitle:
      "Browsers have no persistent local directory write access; this surface offers verifiable Markdown snapshot exports only.",
    mirrorWebUnsupportedNotice:
      "Web cannot write to a local directory in the background, and never deletes or syncs local files automatically. Use the desktop app for a real directory mirror with background scheduling.",
    mirrorWebAttachmentsNote:
      "Snapshots contain Markdown only; use the workspace content ZIP export for attachments and body references.",
    mirrorWebExportFullAction: "Export full snapshot",
    mirrorWebExportIncrementalAction: "Export incremental chain",
    mirrorWebExportingAction: "Exporting…",
    mirrorWebExportLastRun: "Last export: {{timestamp}} (baseline {{seq}})",
    mirrorWebExportNever: "No snapshot exported yet",
    mirrorWebExportSummary: "Exported {{count}} documents with {{files}} archived files",
    mirrorWebExportNoChangeSummary: "Nothing changed since the last export; no empty package was created.",
    copyDraftAction: "Copy draft",
    draftCopiedToast: "Draft copied to clipboard",
    invalidUrlHint: "Enter a valid http:// or https:// URL. Your draft is still editable.",
    expandToQuickCapture: "Expand to Quick Capture",
    quickCaptureDragRegion: "Drag window",
    shortcutSettingsTitle: "Desktop quick-capture shortcut",
    shortcutSettingsDesc: "Show or hide the floating quick-capture window from anywhere; change it here if it conflicts.",
    shortcutActiveLabel: "Active: {{shortcut}}",
    shortcutInactiveLabel: "Not active",
    shortcutPresetLabel: "Shortcut preset",
    shortcutCustomPlaceholder: "e.g. CommandOrControl+Shift+I",
    shortcutCustomAria: "Custom global quick-capture shortcut",
    shortcutApplyAction: "Apply",
    shortcutResetAction: "Reset default",
    shortcutSavedToast: "Updated quick-capture shortcut: {{shortcut}}",
    shortcutApplyFailed: "Could not register shortcut",
    shortcutConflictTitle: "Quick-capture shortcut conflict",
    shortcutConflictDesc: "Failed to register {{shortcut}}: {{error}}",
    shortcutConflictReplaceAction: "Change now",
    shortcutConflictGoSettingsAction: "Open settings",
    workspaceSwitchOpenSyncConflictsAction: "Review sync conflicts",
    workspaceSwitchOpenSyncDiagnosticsAction: "Open sync diagnostics",
  },
};
