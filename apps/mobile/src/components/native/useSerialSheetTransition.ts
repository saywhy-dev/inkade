import { useEffect, useState } from "react";
import { useAppStore } from "../../store/app-store.ts";

/**
 * Serializes adjacent `MobileBottomSheet` / `ConfirmActionSheet` transitions so an outgoing
 * native `<Modal>` finishes its exit animation and unmounts before the next `<Modal>` mounts.
 */
export function useSerialSheetTransition<T extends string>(desired: T | null): T | null {
  const activeModalCount = useAppStore((s) => s.activeModalIds.length);
  const [rendered, setRendered] = useState<T | null>(() =>
    useAppStore.getState().activeModalIds.length === 0 ? desired : null,
  );

  useEffect(() => {
    if (rendered !== null && desired !== rendered) {
      setRendered(null);
      return;
    }
    if (rendered === null && desired !== null && activeModalCount === 0) {
      setRendered(desired);
    }
  }, [activeModalCount, desired, rendered]);

  return rendered;
}
