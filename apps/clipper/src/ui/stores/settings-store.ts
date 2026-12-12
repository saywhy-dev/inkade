import { create } from "zustand";
import {
  type ClipperQueueSnapshot,
  parseClipperQueueSnapshot,
} from "../../core/offline-queue/snapshot.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import {
  DEFAULT_CLIPPER_SETTINGS,
  loadClipperSettings,
  saveClipperSettings,
} from "../../shared/storage/settings.ts";
import { requestClipperQueueSnapshot } from "../shared/queue-snapshot-client.ts";
import {
  projectClipperQueueSnapshot,
  type ClipperQueueProjectionState,
} from "./queue-snapshot-projection.ts";

export interface ClipperSettingsStoreState extends ClipperQueueProjectionState {
  readonly settings: ClipperSettings;
  readonly settingsLoaded: boolean;
  setSettings: (settings: ClipperSettings) => void;
  setSettingsLoaded: (loaded: boolean) => void;
  /**
   * Projects an authoritative background queue snapshot. The only way a surface may change the
   * badge: there is no setter that takes a raw count (P2-23).
   */
  applyOfflineQueueSnapshot: (snapshot: ClipperQueueSnapshot) => void;
  /** Projects an untrusted snapshot payload (message ack); ignores anything that does not parse. */
  applyOfflineQueueSnapshotAck: (raw: unknown) => void;
  refreshSettings: () => Promise<ClipperSettings>;
  /** Re-reads the authoritative snapshot from the background single writer. */
  refreshOfflineQueueSnapshot: () => Promise<ClipperQueueSnapshot | null>;
  saveSettingsPatch: (patch: Partial<ClipperSettings>) => Promise<ClipperSettings>;
}

export const useClipperSettingsStore = create<ClipperSettingsStoreState>((set) => ({
  settings: DEFAULT_CLIPPER_SETTINGS,
  settingsLoaded: false,
  offlineCount: 0,
  deadLetterItems: [],
  queueSnapshot: null,
  setSettings: (settings) => set({ settings }),
  setSettingsLoaded: (settingsLoaded) => set({ settingsLoaded }),
  applyOfflineQueueSnapshot: (snapshot) =>
    set((state) => projectClipperQueueSnapshot(state, snapshot) ?? {}),
  applyOfflineQueueSnapshotAck: (raw) => {
    const snapshot = parseClipperQueueSnapshot(raw);
    if (!snapshot) return;
    set((state) => projectClipperQueueSnapshot(state, snapshot) ?? {});
  },
  refreshSettings: async () => {
    const loaded = await loadClipperSettings();
    set({ settings: loaded, settingsLoaded: true });
    return loaded;
  },
  refreshOfflineQueueSnapshot: async () => {
    const snapshot = await requestClipperQueueSnapshot();
    if (snapshot) set((state) => projectClipperQueueSnapshot(state, snapshot) ?? {});
    return snapshot;
  },
  saveSettingsPatch: async (patch) => {
    const saved = await saveClipperSettings(patch);
    set({ settings: saved });
    return saved;
  },
}));
