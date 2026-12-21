import { readLocalStorageJson, writeLocalStorageJson } from "../../lib/storage.ts";

export type MarkdownMirrorIntervalMinutes = "5" | "15" | "30" | "60";

export interface MarkdownMirrorConfigState {
  readonly enabled: boolean;
  readonly intervalMinutes: MarkdownMirrorIntervalMinutes;
  readonly targetDir: string;
}

export interface PersistedMarkdownMirrorState extends MarkdownMirrorConfigState {
  readonly lastMirroredAt: string | null;
}

export const MIRROR_CONFIG_STORAGE_KEY = "inkade:desktop:markdown-mirror-config:v1";

export const DEFAULT_MIRROR_STATE: PersistedMarkdownMirrorState = {
  enabled: false,
  intervalMinutes: "15",
  targetDir: "inkade-markdown-mirror",
  lastMirroredAt: null,
};

function isIntervalMinutes(value: unknown): value is MarkdownMirrorIntervalMinutes {
  return value === "5" || value === "15" || value === "30" || value === "60";
}

export function readPersistedMirrorState(): PersistedMarkdownMirrorState {
  const saved = readLocalStorageJson(MIRROR_CONFIG_STORAGE_KEY);
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return DEFAULT_MIRROR_STATE;
  const enabled = "enabled" in saved && typeof saved.enabled === "boolean" ? saved.enabled : DEFAULT_MIRROR_STATE.enabled;
  const rawInterval = "intervalMinutes" in saved ? saved.intervalMinutes : undefined;
  const rawTargetDir = "targetDir" in saved ? saved.targetDir : undefined;
  const rawLastMirroredAt = "lastMirroredAt" in saved ? saved.lastMirroredAt : undefined;
  return {
    enabled,
    intervalMinutes: isIntervalMinutes(rawInterval)
      ? rawInterval
      : DEFAULT_MIRROR_STATE.intervalMinutes,
    targetDir:
      typeof rawTargetDir === "string" && rawTargetDir.trim().length > 0
        ? rawTargetDir
        : DEFAULT_MIRROR_STATE.targetDir,
    lastMirroredAt: typeof rawLastMirroredAt === "string" ? rawLastMirroredAt : null,
  };
}

export function writePersistedMirrorState(next: PersistedMarkdownMirrorState): void {
  writeLocalStorageJson(MIRROR_CONFIG_STORAGE_KEY, next);
}

export function resolveMirrorIntervalMs(minutes: MarkdownMirrorIntervalMinutes): number {
  return Number.parseInt(minutes, 10) * 60_000;
}
