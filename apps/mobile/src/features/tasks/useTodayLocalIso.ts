import { todayLocalDateString } from "@inkade/core";
import { useEffect, useState } from "react";
import { AppState } from "react-native";

function computeNextMidnightDelayMs(now: Date = new Date()): number {
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    100,
  );
  return Math.max(250, nextMidnight.getTime() - now.getTime());
}

/**
 * Returns the device-local `YYYY-MM-DD` date string and refreshes automatically across
 * midnight boundaries (re-arming if the timer wakes early) and when the app returns to foreground.
 */
export function useTodayLocalIso(): string {
  const [todayIso, setTodayIso] = useState<string>(() => todayLocalDateString());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNext = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(refresh, computeNextMidnightDelayMs());
    };
    const refresh = () => {
      const latest = todayLocalDateString();
      if (latest !== todayIso) {
        setTodayIso(latest);
        return;
      }
      // Timer woke slightly before local midnight (or after resume): re-arm for remaining delta.
      scheduleNext();
    };
    scheduleNext();
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        refresh();
      }
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      subscription.remove();
    };
  }, [todayIso]);

  return todayIso;
}
