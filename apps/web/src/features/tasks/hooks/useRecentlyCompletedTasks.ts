import type { OutlineNodeId } from "@inkade/core";
import { useCallback, useEffect, useRef, useState } from "react";

export function useRecentlyCompletedTasks(holdMs = 1200) {
  const [recentlyCompletedIds, setRecentlyCompletedIds] = useState<ReadonlySet<OutlineNodeId>>(
    () => new Set(),
  );
  const timersRef = useRef<Map<OutlineNodeId, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const markRecentlyCompleted = useCallback(
    (nodeId: OutlineNodeId, active: boolean) => {
      const prevTimer = timersRef.current.get(nodeId);
      if (prevTimer) {
        clearTimeout(prevTimer);
        timersRef.current.delete(nodeId);
      }
      if (!active) {
        setRecentlyCompletedIds((prev) => {
          if (!prev.has(nodeId)) return prev;
          const next = new Set(prev);
          next.delete(nodeId);
          return next;
        });
        return;
      }
      setRecentlyCompletedIds((prev) => new Set(prev).add(nodeId));
      const timer = setTimeout(() => {
        setRecentlyCompletedIds((prev) => {
          if (!prev.has(nodeId)) return prev;
          const next = new Set(prev);
          next.delete(nodeId);
          return next;
        });
        timersRef.current.delete(nodeId);
      }, holdMs);
      timersRef.current.set(nodeId, timer);
    },
    [holdMs],
  );

  return { recentlyCompletedIds, markRecentlyCompleted };
}
