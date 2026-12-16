import type { TaskId } from "@inkade/core";
import { useCallback, useEffect, useRef, useState } from "react";

export function useRecentlyCompletedTasks(holdMs = 1200) {
  const [recentlyCompletedIds, setRecentlyCompletedIds] = useState<ReadonlySet<TaskId>>(
    () => new Set(),
  );
  const timersRef = useRef<Map<TaskId, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const markRecentlyCompleted = useCallback(
    (taskId: TaskId, active: boolean) => {
      const prevTimer = timersRef.current.get(taskId);
      if (prevTimer) {
        clearTimeout(prevTimer);
        timersRef.current.delete(taskId);
      }
      if (!active) {
        setRecentlyCompletedIds((prev) => {
          if (!prev.has(taskId)) return prev;
          const next = new Set(prev);
          next.delete(taskId);
          return next;
        });
        return;
      }
      setRecentlyCompletedIds((prev) => new Set(prev).add(taskId));
      const timer = setTimeout(() => {
        setRecentlyCompletedIds((prev) => {
          if (!prev.has(taskId)) return prev;
          const next = new Set(prev);
          next.delete(taskId);
          return next;
        });
        timersRef.current.delete(taskId);
      }, holdMs);
      timersRef.current.set(taskId, timer);
    },
    [holdMs],
  );

  return { recentlyCompletedIds, markRecentlyCompleted };
}
