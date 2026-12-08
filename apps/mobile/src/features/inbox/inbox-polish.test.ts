import { describe, expect, test } from "bun:test";
import { extractExcerpt } from "@inkade/core";
import { enUS, zhCN } from "@inkade/i18n";
import {
  buildInboxRowMetaDescriptors,
  computeTomorrowMorningIso,
  formatInboxExcerptPreview,
  isInboxSnoozeActive,
} from "./inbox-helpers.ts";

describe("Inbox excerpt preview normalization & 1-tap triage helpers", () => {
  test("joins heading and body lines with middle dot instead of gluing words together", () => {
    expect(
      formatInboxExcerptPreview(
        "Designing for Clarity & Deference\nGreat mobile interfaces stay calm and focused.",
        "Apple HIG",
      ),
    ).toBe("Designing for Clarity & Deference · Great mobile interfaces stay calm and focused.");

    expect(
      formatInboxExcerptPreview(
        "# Clip Title\n\n## Key Principle\n\nContent starts here.",
        "Clip Title",
      ),
    ).toBe("Key Principle · Content starts here.");

    expect(
      formatInboxExcerptPreview(
        "First complete sentence.\nSecond sentence follows.",
        "Different Title",
      ),
    ).toBe("First complete sentence. Second sentence follows.");

    const coreExcerpt = extractExcerpt(
      "# Apple HIG\n\n## Designing for Clarity & Deference\n\nGreat mobile interfaces stay calm and focused.",
    );
    expect(formatInboxExcerptPreview(coreExcerpt, "Apple HIG")).toBe(
      "Designing for Clarity & Deference · Great mobile interfaces stay calm and focused.",
    );
  });

  test("returns undefined for empty or duplicate-only excerpts", () => {
    expect(formatInboxExcerptPreview(undefined, "Title")).toBeUndefined();
    expect(formatInboxExcerptPreview("   ", "Title")).toBeUndefined();
    expect(formatInboxExcerptPreview("# Exact Title", "Exact Title")).toBeUndefined();
  });

  test("computeTomorrowMorningIso schedules an active future snooze and all 3 dock keys are symmetric", () => {
    const now = new Date(2026, 11, 8, 14, 30, 0, 0);
    const tomorrowMorningIso = computeTomorrowMorningIso(now);
    const parsed = new Date(tomorrowMorningIso);

    expect(parsed.getFullYear()).toBe(2026);
    expect(parsed.getMonth()).toBe(11);
    expect(parsed.getDate()).toBe(9);
    expect(parsed.getHours()).toBe(9);
    expect(parsed.getMinutes()).toBe(0);
    expect(isInboxSnoozeActive(tomorrowMorningIso, now.getTime())).toBe(true);

    for (const key of ["triageLater", "triageMoveSpace", "triageFullDoc"] as const) {
      expect(zhCN.mobile.inbox[key].trim().length).toBeGreaterThan(0);
      expect(enUS.mobile.inbox[key].trim().length).toBeGreaterThan(0);
    }
  });

  test("omits redundant Unread text from Inbox row metadata when outer gutter unread dot is visible (<=3 total signals)", () => {
    const unreadClipMeta = buildInboxRowMetaDescriptors({
      isUnread: true,
      sourceHost: "developer.apple.com",
      spaceName: "Inbox",
      relativeTime: "5m ago",
      kindLabel: "Clip",
    });
    // Outer gutter unread dot (1) + 2 meta items (source, time) = 3 visual signals total; no "Unread" text.
    expect(unreadClipMeta.map((item) => item.key)).toEqual(["source", "time"]);
    expect(unreadClipMeta.map((item) => item.label)).not.toContain(zhCN.common.unread);
    expect(unreadClipMeta.map((item) => item.label)).not.toContain(enUS.common.unread);

    const readArticleMeta = buildInboxRowMetaDescriptors({
      isUnread: false,
      sourceHost: null,
      spaceName: "Inbox",
      relativeTime: "1h ago",
      kindLabel: "Article",
    });
    // No leading dot + 3 meta items (space, time, kind) = 3 visual signals total.
    expect(readArticleMeta.map((item) => item.key)).toEqual(["space", "time", "kind"]);
  });

  test("preserves symmetric swipe action labels and document-kind labels across zh-CN and en-US", () => {
    for (const swipeKey of ["swipeArchive", "swipeMove", "swipeTrash"] as const) {
      expect(zhCN.mobile.inbox[swipeKey].trim().length).toBeGreaterThan(0);
      expect(enUS.mobile.inbox[swipeKey].trim().length).toBeGreaterThan(0);
    }

    for (const kindKey of ["kindArticle", "kindOutline", "kindClip"] as const) {
      expect(zhCN.mobile.library[kindKey].trim().length).toBeGreaterThan(0);
      expect(enUS.mobile.library[kindKey].trim().length).toBeGreaterThan(0);
    }

    const unreadOutlineMeta = buildInboxRowMetaDescriptors({
      isUnread: true,
      sourceHost: null,
      spaceName: "Research",
      relativeTime: "2m ago",
      kindLabel: enUS.mobile.library.kindOutline,
    });
    expect(unreadOutlineMeta.map((item) => item.key)).toEqual(["space", "time"]);
  });
});
