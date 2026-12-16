import { describe, expect, test } from "bun:test";
import { extractExcerpt } from "@inkade/core";
import { enUS, zhCN } from "@inkade/i18n";
import {
  buildInboxRowMetaDescriptors,
  computeInboxBadgeCount,
  computeTomorrowMorningIso,
  countThreadAttention,
  formatInboxExcerptPreview,
  isInboxSnoozeActive,
  resolveThreadAlertPresentation,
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

  test("zero-item inbox empty state copy is symmetric across zh-CN and en-US", () => {
    for (const key of ["emptyInbox", "emptyInboxDescription", "emptyInboxCta"] as const) {
      expect(zhCN.mobile.inbox[key].trim().length).toBeGreaterThan(0);
      expect(enUS.mobile.inbox[key].trim().length).toBeGreaterThan(0);
    }
    expect(enUS.mobile.inbox.emptyInboxDescription).not.toBe(enUS.mobile.inbox.emptyInbox);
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

  test("counts waiting and failed thread bindings so failures never lose their reminder", () => {
    const makeBinding = (
      id: string,
      status: "waiting_input" | "failed" | "running" | "completed",
      pendingApproval?: { decision: string | null },
    ) =>
      ({
        id,
        status,
        pendingApproval: pendingApproval
          ? {
              id: `apr_${id}`,
              action: "update_document",
              risk: "medium",
              decision: pendingApproval.decision,
              decidedAt: null,
            }
          : undefined,
      }) as never;
    const bindings = [
      makeBinding("thr_wait", "waiting_input"),
      makeBinding("thr_approval", "running", { decision: null }),
      makeBinding("thr_failed_1", "failed"),
      makeBinding("thr_failed_2", "failed"),
      makeBinding("thr_decided", "running", { decision: "approved" }),
      makeBinding("thr_done", "completed"),
    ];
    expect(countThreadAttention(bindings)).toEqual({ waiting: 2, failed: 2, total: 4 });
    expect(computeInboxBadgeCount([], 1, 1, 4)).toBe(6);
  });

  test("keeps waiting-only, failed-only, and mixed thread alerts on distinct tones and copy", () => {
    expect(resolveThreadAlertPresentation({ waiting: 2, failed: 0, total: 2 })).toEqual({
      tone: "waiting",
      backgroundColor: "warningSubtle",
      accentColor: "warning",
      messageKey: "mobile.tabs.threadAlertWaiting",
    });
    expect(resolveThreadAlertPresentation({ waiting: 0, failed: 1, total: 1 })).toEqual({
      tone: "failed",
      backgroundColor: "destructiveSubtle",
      accentColor: "destructive",
      messageKey: "mobile.tabs.threadAlertFailed",
    });
    expect(resolveThreadAlertPresentation({ waiting: 2, failed: 1, total: 3 })).toEqual({
      tone: "mixed",
      backgroundColor: "destructiveSubtle",
      accentColor: "destructive",
      messageKey: "mobile.tabs.threadAlertWaitingAndFailed",
    });

    // Waiting-only copy must never surface a bogus "0 failed" clause.
    expect(zhCN.mobile.tabs.threadAlertWaiting).toContain("{{waiting}}");
    expect(zhCN.mobile.tabs.threadAlertWaiting).not.toContain("失败");
    expect(enUS.mobile.tabs.threadAlertWaiting).toContain("{{waiting}}");
    expect(enUS.mobile.tabs.threadAlertWaiting).not.toContain("failed");

    // Failed-only copy only mentions failures; mixed copy mentions both counts.
    expect(zhCN.mobile.tabs.threadAlertFailed).toContain("{{failed}}");
    expect(zhCN.mobile.tabs.threadAlertFailed).not.toContain("等待");
    expect(enUS.mobile.tabs.threadAlertFailed).toContain("{{failed}}");
    expect(enUS.mobile.tabs.threadAlertFailed).not.toContain("waiting");
    expect(zhCN.mobile.tabs.threadAlertWaitingAndFailed).toContain("{{waiting}}");
    expect(zhCN.mobile.tabs.threadAlertWaitingAndFailed).toContain("{{failed}}");
    expect(enUS.mobile.tabs.threadAlertWaitingAndFailed).toContain("{{waiting}}");
    expect(enUS.mobile.tabs.threadAlertWaitingAndFailed).toContain("{{failed}}");
  });
});
