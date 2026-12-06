import { create } from "zustand";
import { countClipperQueueBuckets } from "../../core/offline-queue-policy.ts";
import type { ClipperOfflineQueueItem, ClipperSettings } from "../../shared/storage/types.ts";
import {
  DEFAULT_CLIPPER_SETTINGS,
  loadClipperSettings,
  saveClipperSettings,
} from "../../shared/storage/settings.ts";
import { loadOfflineQueueItems } from "../../shared/storage/offline-queue.ts";

export interface ClipperSettingsStoreState {
  readonly settings: ClipperSettings;
  readonly settingsLoaded: boolean;
  readonly offlineCount: number;
  readonly deadLetterItems: readonly ClipperOfflineQueueItem[];
  setSettings: (settings: ClipperSettings) => void;
  setSettingsLoaded: (loaded: boolean) => void;
  setOfflineCount: (countOrUpdater: number | ((prev: number) => number)) => void;
  setOfflineQueueSnapshot: (items: readonly ClipperOfflineQueueItem[]) => void;
  refreshSettings: () => Promise<ClipperSettings>;
  refreshOfflineCount: () => Promise<number>;
  saveSettingsPatch: (patch: Partial<ClipperSettings>) => Promise<ClipperSettings>;
}

export const useClipperSettingsStore = create<ClipperSettingsStoreState>((set) => ({
  settings: DEFAULT_CLIPPER_SETTINGS,
  settingsLoaded: false,
  offlineCount: 0,
  deadLetterItems: [],
  setSettings: (settings) => set({ settings }),
  setSettingsLoaded: (settingsLoaded) => set({ settingsLoaded }),
  setOfflineCount: (countOrUpdater) =>
    set((state) => ({
      offlineCount:
        typeof countOrUpdater === "function"
          ? countOrUpdater(state.offlineCount)
          : countOrUpdater,
    })),
  setOfflineQueueSnapshot: (items) => {
    const counts = countClipperQueueBuckets(items);
    set({
      offlineCount: counts.activeCount,
      deadLetterItems: counts.deadLetterItems,
    });
  },
  refreshSettings: async () => {
    const loaded = await loadClipperSettings();
    set({ settings: loaded, settingsLoaded: true });
    return loaded;
  },
  refreshOfflineCount: async () => {
    const items = await loadOfflineQueueItems();
    const counts = countClipperQueueBuckets(items);
    set({
      offlineCount: counts.activeCount,
      deadLetterItems: counts.deadLetterItems,
    });
    return counts.activeCount;
  },
  saveSettingsPatch: async (patch) => {
    const saved = await saveClipperSettings(patch);
    set({ settings: saved });
    return saved;
  },
}));
