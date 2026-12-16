/** Live minute-of-day clock for the Agenda now-indicator (30s cadence, cleaned on unmount). */
import { useEffect, useState } from "react";

function resolveAgendaNowMinute(now: Date = new Date()): number {
  return now.getHours() * 60 + now.getMinutes();
}

export function useAgendaNowMinute(): number {
  const [minute, setMinute] = useState(() => resolveAgendaNowMinute());
  useEffect(() => {
    const timer = setInterval(() => setMinute(resolveAgendaNowMinute()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return minute;
}
