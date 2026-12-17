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
  const saved = readLocalStorageJson<Partial<PersistedMarkdownMirrorState>>(MIRROR_CONFIG_STORAGE_KEY);
  if (!saved || typeof saved !== "object") return DEFAULT_MIRROR_STATE;
  return {
    enabled: typeof saved.enabled === "boolean" ? saved.enabled : DEFAULT_MIRROR_STATE.enabled,
    intervalMinutes: isIntervalMinutes(saved.intervalMinutes)
      ? saved.intervalMinutes
      : DEFAULT_MIRROR_STATE.intervalMinutes,
    targetDir:
      typeof saved.targetDir === "string" && saved.targetDir.trim().length > 0
        ? saved.targetDir
        : DEFAULT_MIRROR_STATE.targetDir,
    lastMirroredAt: typeof saved.lastMirroredAt === "string" ? saved.lastMirroredAt : null,
  };
}

export function writePersistedMirrorState(next: PersistedMarkdownMirrorState): void {
  writeLocalStorageJson(MIRROR_CONFIG_STORAGE_KEY, next);
}

export function resolveMirrorIntervalMs(minutes: MarkdownMirrorIntervalMinutes): number {
  return Number.parseInt(minutes, 10) * 60_000;
}
