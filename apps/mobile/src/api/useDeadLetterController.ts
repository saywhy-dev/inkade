import { useInkadeTranslation } from "@inkade/i18n";
import type { DeadLetterRecord } from "@inkade/sync-engine";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useState } from "react";
import { formatErrorMessage } from "../lib/errors.ts";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { formatSyncDeadLetterAsMarkdown } from "../storage/sync-sqlite-store.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  discardMobileDeadLetterMutation,
  getActiveMobileSyncStores,
  retryMobileDeadLetterMutation,
} from "./client.ts";

export function useDeadLetterController(
  pendingMutationCount: number,
  deadLetterMutationCount: number,
) {
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const [items, setItems] = useState<readonly DeadLetterRecord[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const next = await getActiveMobileSyncStores()
      .then((stores) => stores.outboxStore.listDeadLetters())
      .catch(() => []);
    setItems(next);
  }, []);

  useEffect(() => {
    void load();
  }, [deadLetterMutationCount, pendingMutationCount, load]);

  const retry = async (id: string): Promise<void> => {
    setBusyId(id);
    try {
      const ok = await retryMobileDeadLetterMutation(id);
      await load();
      if (ok) showToast({ message: t("mobile.offline.retriedToast"), tone: "success" });
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const copyMarkdown = async (item: DeadLetterRecord): Promise<void> => {
    try {
      await Clipboard.setStringAsync(formatSyncDeadLetterAsMarkdown(item));
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("common.copied"), tone: "success" });
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };

  const discard = async (id: string): Promise<void> => {
    setBusyId(id);
    try {
      const removed = await discardMobileDeadLetterMutation(id);
      await load();
      if (removed) showToast({ message: t("mobile.offline.discardedToast"), tone: "success" });
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  return { items, busyId, retry, copyMarkdown, discard };
}
