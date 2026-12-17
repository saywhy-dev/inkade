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
  return Math.max(1_000, nextMidnight.getTime() - now.getTime());
}

/**
 * Returns the device-local `YYYY-MM-DD` date string and refreshes automatically across
 * midnight boundaries and when the app returns to the foreground (`AppState === "active"`).
 */
export function useTodayLocalIso(): string {
  const [todayIso, setTodayIso] = useState<string>(() => todayLocalDateString());

  useEffect(() => {
    const refresh = () => {
      const latest = todayLocalDateString();
      setTodayIso((prev) => (prev === latest ? prev : latest));
    };
    const timer = setTimeout(refresh, computeNextMidnightDelayMs());
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        refresh();
      }
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [todayIso]);

  return todayIso;
}
