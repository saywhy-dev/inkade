import { useMemo, useState } from "react";
import { useEventListener } from "usehooks-ts";
import { useEffect } from "react";
import { readStorageJson, writeStorageJson } from "../../lib/storage.ts";
import { isSnoozeActive } from "./inbox-engine.ts";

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

function getInboxStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.localStorage : undefined;
}

function readJsonRecord<T>(key: string): Record<string, T> {
  const parsed = readStorageJson<unknown>(getInboxStorage(), key);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return parsed as Record<string, T>;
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
  if (pruned) {
    writeStorageJson(getInboxStorage(), SNOOZE_STORAGE_KEY, snoozeMap);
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
  const storage = getInboxStorage();
  if (!storage) return;
  const current = readJsonRecord<string>(SNOOZE_STORAGE_KEY);
  if (snoozedUntil) {
    current[id] = snoozedUntil;
  } else {
    delete current[id];
  }
  writeStorageJson(storage, SNOOZE_STORAGE_KEY, current);
  notifyInboxLocalStateChange();
}

export function setBindingInboxUnread(id: string, unread: boolean): void {
  const storage = getInboxStorage();
  if (!storage) return;
  const current = readJsonRecord<boolean>(UNREAD_STORAGE_KEY);
  current[id] = unread;
  writeStorageJson(storage, UNREAD_STORAGE_KEY, current);
  notifyInboxLocalStateChange();
}

export function useInboxLocalState(clockTickMs?: number): InboxLocalState {
  const [revision, setRevision] = useState(0);

  const bumpRevision = () => setRevision((prev) => prev + 1);
  useEventListener("storage", bumpRevision);

  useEffect(() => subscribeInboxLocalState(bumpRevision), []);

  return useMemo(() => {
    void revision;
    return readInboxLocalState(clockTickMs);
  }, [clockTickMs, revision]);
}
