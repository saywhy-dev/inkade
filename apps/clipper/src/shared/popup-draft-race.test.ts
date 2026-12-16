import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clearPopupDraft, loadPopupDraft, savePopupDraft } from "./storage/popup-draft.ts";
import {
  installWebExtMock,
  type InstalledWebExtMock,
  type MemoryStorageArea,
} from "../test-helpers/mock-webext.ts";

const DRAFT_URL = "https://example.com/draft-race";

/** Session area whose first read is held open, modelling a save in flight during a clip. */
function gatedSessionArea(gate: Promise<void>): MemoryStorageArea {
  const store: Record<string, unknown> = {};
  let firstRead = true;
  return {
    store,
    async get(keys) {
      if (firstRead) {
        firstRead = false;
        await gate;
      }
      if (keys == null) return { ...store };
      if (typeof keys === "string") {
        return keys in store ? { [keys]: store[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const key of keys as readonly string[]) {
          if (key in store) out[key] = store[key];
        }
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [key, fallback] of Object.entries(keys)) {
        out[key] = key in store ? store[key] : fallback;
      }
      return out;
    },
    set(items) {
      Object.assign(store, items);
      return Promise.resolve();
    },
    remove(keys) {
      for (const key of typeof keys === "string" ? [keys] : keys) delete store[key];
      return Promise.resolve();
    },
    clear() {
      for (const key of Object.keys(store)) delete store[key];
      return Promise.resolve();
    },
  };
}

describe("@inkade/clipper popup draft discard generation", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    webExt = installWebExtMock();
  });

  afterEach(() => {
    webExt.restore();
  });

  test("S11-F12: a save resolving after discardDraft cannot resurrect the clipped draft", async () => {
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    webExt.restore();
    webExt = installWebExtMock({ session: gatedSessionArea(gate) });

    const inFlightSave = savePopupDraft({
      url: DRAFT_URL,
      title: "Stale pre-clip title",
      tagsCsv: "stale",
      spaceId: "",
      highlightNote: "",
      aiSummary: "",
      personalNote: "",
      bodyOverride: "stale body that must never come back",
    });
    // Let the save reach (and block on) its storage read.
    await Promise.resolve();

    const clear = clearPopupDraft(DRAFT_URL);
    openGate();
    await Promise.all([inFlightSave, clear]);

    expect(await loadPopupDraft(DRAFT_URL)).toBeNull();
  });

  test("a save after the discard is still persisted normally", async () => {
    await clearPopupDraft(DRAFT_URL);
    await savePopupDraft({
      url: DRAFT_URL,
      title: "Fresh draft",
      tagsCsv: "",
      spaceId: "",
      highlightNote: "",
      aiSummary: "",
      personalNote: "",
      bodyOverride: "",
    });
    const loaded = await loadPopupDraft(DRAFT_URL);
    expect(loaded?.title).toBe("Fresh draft");
  });

  test("concurrent saves for the same URL keep the newest values without losing each other", async () => {
    await Promise.all([
      savePopupDraft({
        url: DRAFT_URL,
        title: "First",
        tagsCsv: "",
        spaceId: "",
        highlightNote: "",
        aiSummary: "",
        personalNote: "",
        bodyOverride: "",
      }),
      savePopupDraft({
        url: DRAFT_URL,
        title: "Second",
        tagsCsv: "a,b",
        spaceId: "",
        highlightNote: "",
        aiSummary: "",
        personalNote: "",
        bodyOverride: "",
      }),
    ]);
    const loaded = await loadPopupDraft(DRAFT_URL);
    expect(loaded?.title).toBe("Second");
    expect(loaded?.tagsCsv).toBe("a,b");
  });
});
