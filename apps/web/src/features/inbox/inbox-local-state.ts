import { isSnoozeActive } from "./inbox-engine.ts";
import { useCallback, useEffect, useState } from "react";
import { useEventListener } from "usehooks-ts";

const SNOOZE_STORAGE_KEY = "inkade:inbox:binding-snooze:v1";
const UNREAD_STORAGE_KEY = "inkade:inbox:binding-unread:v1";

const listeners = new Set<() => void>();

export function subscribeInboxLocalState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export interface InboxLocalState {
  readonly snoozeMap: Readonly<Record<string, string>>;
  readonly unreadMap: Readonly<Record<string, boolean>>;
}

function readJsonRecord<T>(key: string): Record<string, T> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, T>;
  } catch {
    return {};
  }
}

export function readInboxLocalState(nowMs: number = Date.now()): InboxLocalState {
  const rawSnooze = readJsonRecord<string>(SNOOZE_STORAGE_KEY);
  const snoozeMap: Record<string, string> = {};
  let pruned = false;
  for (const [id, until] of Object.entries(rawSnooze)) {
    if (isSnoozeActive(until, nowMs)) {
      snoozeMap[id] = until;
    } else {
      pruned = true;
    }
  }
  if (pruned && typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SNOOZE_STORAGE_KEY, JSON.stringify(snoozeMap));
    } catch {
      // ignore storage errors
    }
  }
  const unreadMap = readJsonRecord<boolean>(UNREAD_STORAGE_KEY);
  return { snoozeMap, unreadMap };
}

function notifyInboxLocalStateChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function setBindingInboxSnooze(id: string, snoozedUntil: string | null): void {
  if (typeof window === "undefined") return;
  const current = readJsonRecord<string>(SNOOZE_STORAGE_KEY);
  if (snoozedUntil) {
    current[id] = snoozedUntil;
  } else {
    delete current[id];
  }
  try {
    window.localStorage.setItem(SNOOZE_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // ignore storage errors
  }
  notifyInboxLocalStateChange();
}

export function setBindingInboxUnread(id: string, unread: boolean): void {
  if (typeof window === "undefined") return;
  const current = readJsonRecord<boolean>(UNREAD_STORAGE_KEY);
  current[id] = unread;
  try {
    window.localStorage.setItem(UNREAD_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // ignore storage errors
  }
  notifyInboxLocalStateChange();
}

export function useInboxLocalState(): InboxLocalState {
  const [state, setState] = useState<InboxLocalState>(() => readInboxLocalState());
  const sync = useCallback(() => {
    setState(readInboxLocalState());
  }, []);

  useEventListener("storage", sync);

  useEffect(() => {
    const unsubscribe = subscribeInboxLocalState(sync);
    const timer = window.setInterval(sync, 60_000);
    return () => {
      unsubscribe();
      window.clearInterval(timer);
    };
  }, [sync]);

  return state;
}
