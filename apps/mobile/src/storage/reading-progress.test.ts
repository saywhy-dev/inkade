import { beforeEach, describe, expect, test } from "bun:test";
import { MOBILE_KV_KEYS } from "./keys.ts";
import { readKvString, writeKvString } from "./kv.ts";
import {
  clearReadingProgress,
  getDocumentReadingProgress,
  isVisibleReadingProgress,
  MAX_READING_PROGRESS_ENTRIES,
  readReadingProgressMap,
  saveDocumentReadingProgress,
  subscribeReadingProgress,
} from "./reading-progress.ts";

describe("@inkade/mobile reading-progress storage", () => {
  beforeEach(() => {
    clearReadingProgress();
  });

  test("clamps progress to [0, 1], clears entries <= 0.02, stores >= 0.99 as 1, and evaluates visibility range", () => {
    expect(isVisibleReadingProgress(0)).toBe(false);
    expect(isVisibleReadingProgress(0.05)).toBe(false);
    expect(isVisibleReadingProgress(0.06)).toBe(true);
    expect(isVisibleReadingProgress(0.5)).toBe(true);
    expect(isVisibleReadingProgress(0.97)).toBe(true);
    expect(isVisibleReadingProgress(0.98)).toBe(false);
    expect(isVisibleReadingProgress(1)).toBe(false);
    expect(isVisibleReadingProgress(Number.NaN)).toBe(false);

    saveDocumentReadingProgress("doc_1", 0.42);
    expect(getDocumentReadingProgress("doc_1")).toBe(0.42);
    expect(readReadingProgressMap()["doc_1"]).toBe(0.42);

    // Near-bottom / >1 clamps cleanly to 1 (hidden from in-progress indicator)
    saveDocumentReadingProgress("doc_1", 0.992);
    expect(getDocumentReadingProgress("doc_1")).toBe(1);
    expect(isVisibleReadingProgress(getDocumentReadingProgress("doc_1"))).toBe(false);

    saveDocumentReadingProgress("doc_2", 1.8);
    expect(getDocumentReadingProgress("doc_2")).toBe(1);

    // Returning near top (<= 0.02) or negative clears the entry
    saveDocumentReadingProgress("doc_1", 0.02);
    expect(getDocumentReadingProgress("doc_1")).toBe(0);
    expect(readReadingProgressMap()["doc_1"]).toBeUndefined();

    saveDocumentReadingProgress("doc_2", -0.5);
    expect(getDocumentReadingProgress("doc_2")).toBe(0);

    // Invalid inputs are ignored safely
    saveDocumentReadingProgress("   ", 0.5);
    saveDocumentReadingProgress("doc_nan", Number.NaN);
    expect(readReadingProgressMap()).toEqual({});
  });

  test("caps stored entries to latest 200 documents with true LRU recency refresh", () => {
    for (let i = 0; i < MAX_READING_PROGRESS_ENTRIES; i += 1) {
      saveDocumentReadingProgress(`doc_${i}`, 0.35);
    }
    expect(Object.keys(readReadingProgressMap()).length).toBe(MAX_READING_PROGRESS_ENTRIES);

    // Refresh doc_0 so it becomes the most recently updated entry
    saveDocumentReadingProgress("doc_0", 0.65);

    // Adding 3 new docs evicts doc_1, doc_2, doc_3 — NOT refreshed doc_0
    saveDocumentReadingProgress("doc_new_1", 0.25);
    saveDocumentReadingProgress("doc_new_2", 0.25);
    saveDocumentReadingProgress("doc_new_3", 0.25);

    const map = readReadingProgressMap();
    expect(Object.keys(map).length).toBe(MAX_READING_PROGRESS_ENTRIES);
    expect(map["doc_0"]).toBe(0.65);
    expect(map["doc_1"]).toBeUndefined();
    expect(map["doc_2"]).toBeUndefined();
    expect(map["doc_3"]).toBeUndefined();
    expect(map["doc_4"]).toBe(0.35);
    expect(map["doc_new_3"]).toBe(0.25);
  });

  test("notifies subscribers on updates & clear, supports unsubscribe, and persists to KV", () => {
    const snapshots: Array<Readonly<Record<string, number>>> = [];
    const unsubscribe = subscribeReadingProgress((map) => {
      snapshots.push(map);
    });

    saveDocumentReadingProgress("doc_alpha", 0.55);
    saveDocumentReadingProgress("doc_alpha", 0.55); // identical value at LRU tail -> no redundant emit
    saveDocumentReadingProgress("doc_beta", 0.72);

    expect(snapshots.length).toBe(2);
    expect(snapshots[0]).toEqual({ doc_alpha: 0.55 });
    expect(snapshots[1]).toEqual({ doc_alpha: 0.55, doc_beta: 0.72 });
    expect(readKvString(MOBILE_KV_KEYS.readingProgress)).toContain("doc_alpha");

    clearReadingProgress();
    expect(snapshots.length).toBe(3);
    expect(snapshots[2]).toEqual({});
    expect(readKvString(MOBILE_KV_KEYS.readingProgress)).toBeNull();

    unsubscribe();
    saveDocumentReadingProgress("doc_gamma", 0.33);
    expect(snapshots.length).toBe(3);
  });

  test("tolerates malformed persisted KV JSON cleanly", () => {
    clearReadingProgress();
    writeKvString(MOBILE_KV_KEYS.readingProgress, "{corrupt json");
    // Ensure saving recovers and overwrites cleanly without throwing
    saveDocumentReadingProgress("doc_recover", 0.4);
    expect(getDocumentReadingProgress("doc_recover")).toBe(0.4);
  });
});
