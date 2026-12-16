import { describe, expect, test } from "bun:test";
import type { SendMessageKey } from "@inkade/core";
import {
  clearLastHomeViewPath,
  HOME_VIEW_PATHS,
  isHomeViewPath,
  isSendKeyImePending,
  LAST_HOME_VIEW_STORAGE_KEY,
  readLastHomeViewPath,
  recordHomeView,
  resolveDefaultHomeRoute,
  shouldSubmitWithSendKey,
  stripHomeViewBasePath,
  writeLastHomeViewPath,
  type SendKeyEventLike,
} from "./send-key.ts";

function makeStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

function keyEvent(overrides: Partial<SendKeyEventLike> = {}): SendKeyEventLike {
  return { key: "Enter", ...overrides };
}

describe("shouldSubmitWithSendKey", () => {
  const typed = (sendMessageKey: SendMessageKey): readonly boolean[] => {
    const cases: readonly SendKeyEventLike[] = [
      keyEvent(),
      keyEvent({ shiftKey: true }),
      keyEvent({ metaKey: true }),
      keyEvent({ ctrlKey: true }),
      keyEvent({ altKey: true }),
      keyEvent({ key: "a" }),
    ];
    return cases.map((event) => shouldSubmitWithSendKey(event, sendMessageKey));
  };

  test('"enter" submits on bare Enter only', () => {
    expect(typed("enter")).toEqual([true, false, false, false, false, false]);
  });

  test('"mod-enter" submits on ⌘/Ctrl + Enter and keeps bare Enter for line breaks', () => {
    expect(typed("mod-enter")).toEqual([false, false, true, true, false, false]);
  });

  test("never submits while an IME composition is confirming a candidate", () => {
    // React synthetic event carrying a composing native event.
    expect(
      shouldSubmitWithSendKey(keyEvent({ nativeEvent: { isComposing: true } }), "enter"),
    ).toBe(false);
    expect(
      shouldSubmitWithSendKey(keyEvent({ nativeEvent: { isComposing: true, keyCode: 229 } }), "mod-enter"),
    ).toBe(false);
    // Plain DOM KeyboardEvent shape (no nativeEvent wrapper).
    expect(shouldSubmitWithSendKey(keyEvent({ isComposing: true }), "enter")).toBe(false);
    expect(shouldSubmitWithSendKey(keyEvent({ keyCode: 229 }), "enter")).toBe(false);
    // Safari-style composition where only keyCode reports 229.
    expect(shouldSubmitWithSendKey(keyEvent({ nativeEvent: { keyCode: 229 } }), "enter")).toBe(false);
  });

  test("isSendKeyImePending mirrors both event layers", () => {
    expect(isSendKeyImePending(keyEvent())).toBe(false);
    expect(isSendKeyImePending(keyEvent({ nativeEvent: { isComposing: true } }))).toBe(true);
    expect(isSendKeyImePending(keyEvent({ keyCode: 229 }))).toBe(true);
  });
});

describe("defaultHomeView last-route storage", () => {
  test("validates home view paths", () => {
    expect(HOME_VIEW_PATHS).toEqual(["/daily", "/tasks", "/inbox", "/library"]);
    for (const path of HOME_VIEW_PATHS) expect(isHomeViewPath(path)).toBe(true);
    expect(isHomeViewPath("/settings/workspace")).toBe(false);
    expect(isHomeViewPath("/docs/doc_1")).toBe(false);
  });

  test("records, reads, clears, and resolves the last main view", () => {
    const storage = makeStorage();
    expect(readLastHomeViewPath(storage)).toBeNull();
    expect(resolveDefaultHomeRoute("last", storage)).toBe("/daily");

    writeLastHomeViewPath("/tasks", storage);
    expect(storage.getItem(LAST_HOME_VIEW_STORAGE_KEY)).toBe("/tasks");
    expect(readLastHomeViewPath(storage)).toBe("/tasks");
    expect(resolveDefaultHomeRoute("last", storage)).toBe("/tasks");

    // Records only the four main views and strips the deployment base path.
    expect(recordHomeView("/inkade/library", { basePath: "/inkade", storage })).toBe("/library");
    expect(readLastHomeViewPath(storage)).toBe("/library");
    expect(recordHomeView("/inkade/settings/workspace", { basePath: "/inkade", storage })).toBeNull();
    expect(readLastHomeViewPath(storage)).toBe("/library");

    clearLastHomeViewPath(storage);
    expect(readLastHomeViewPath(storage)).toBeNull();
  });

  test("ignores junk persisted values and resolves explicit preferences", () => {
    const storage = makeStorage({ [LAST_HOME_VIEW_STORAGE_KEY]: "/daily?tab=x" });
    expect(readLastHomeViewPath(storage)).toBeNull();

    expect(resolveDefaultHomeRoute("daily", storage)).toBe("/daily");
    expect(resolveDefaultHomeRoute("tasks", storage)).toBe("/tasks");
    expect(resolveDefaultHomeRoute("inbox", storage)).toBe("/inbox");
    expect(resolveDefaultHomeRoute("library", storage)).toBe("/library");
    expect(resolveDefaultHomeRoute("last", storage)).toBe("/daily");
  });

  test("stripHomeViewBasePath keeps base-path deployments unambiguous", () => {
    expect(stripHomeViewBasePath("/inkade/daily", "/inkade")).toBe("/daily");
    expect(stripHomeViewBasePath("/inkade", "/inkade")).toBe("/");
    expect(stripHomeViewBasePath("/daily", "")).toBe("/daily");
    expect(stripHomeViewBasePath("/other/daily", "/inkade")).toBe("/other/daily");
  });
});
