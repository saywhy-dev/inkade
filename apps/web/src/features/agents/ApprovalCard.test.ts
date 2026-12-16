import "../../test-utils/bootstrap-dom.ts";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { asApprovalId, type AgentPendingApproval } from "@inkade/core";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApprovalCard, computeRemainingApprovalMs } from "./ApprovalCard.tsx";
import { formatCountdownMmSs } from "../shared/formatters.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});
afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("ApprovalCard", () => {
  it("computes the honest remaining countdown from the server expiry", () => {
    const now = Date.parse("2026-11-24T06:00:00.000Z");
    const expiresAt = "2026-11-24T06:02:15.000Z";
    const remaining = computeRemainingApprovalMs(expiresAt, now);
    expect(remaining).toBe(135_000);
    expect(formatCountdownMmSs(remaining!)).toBe("02:15");
    expect(computeRemainingApprovalMs("2026-11-24T05:59:00.000Z", now)).toBe(0);
    expect(computeRemainingApprovalMs(null, now)).toBeNull();
  });

  it("renders full context, activity details, diff, high-risk warning, and host session link", () => {
    const fixedNowMs = Date.parse("2026-11-24T06:00:00.000Z");
    const origDateNow = Date.now;
    Date.now = () => fixedNowMs;
    try {
      const approval: AgentPendingApproval = {
        id: asApprovalId("apr_1"),
        action: "Update Executive Summary",
        risk: "high",
        question: "Apply the rewrite?",
        context: "Line one\nLine two with long context",
        expiresAt: new Date(fixedNowMs + 90_000).toISOString(),
        diffPreview: {
          oldSnippet: "Legacy throughput was 40 req/s",
          newSnippet: "Updated throughput benchmark is 120 req/s",
        },
      };

      const html = renderToStaticMarkup(
        React.createElement(InkadeI18nProvider, {
          locale: "en-US",
          children: React.createElement(ApprovalCard, {
            activities: [
              {
                id: "act_1",
                kind: "action",
                summary: "Read source file",
                detail: "Full tool detail with\nmultiple lines",
                createdAt: "2026-11-24T05:59:00.000Z",
              },
            ],
            adeKind: "bb",
            approval,
            deepLink: "https://example.com/session/1",
            onDecision: () => {},
            onUndo: () => {},
          }),
        }),
      );

      expect(html).toContain('data-slot="approval-card"');
      expect(html).toContain('data-slot="approval-context-section"');
      expect(html).toContain("Line one\nLine two with long context");
      expect(html).toContain('data-slot="approval-activities"');
      expect(html).toContain("Full tool detail with\nmultiple lines");
      expect(html).toContain('data-slot="approval-diff-preview"');
      expect(html).toContain("Legacy throughput was 40 req/s");
      expect(html).toContain("High-risk action may be irreversible");
      expect(html).toContain("https://example.com/session/1");
      expect(html).not.toContain('data-countdown-paused');
    } finally {
      Date.now = origDateNow;
    }
  });

  it("disables every decision path once the server deadline has passed", () => {
    const fixedNowMs = Date.parse("2026-11-24T06:00:00.000Z");
    const origDateNow = Date.now;
    Date.now = () => fixedNowMs;
    try {
      const approval: AgentPendingApproval = {
        id: asApprovalId("apr_expired"),
        action: "Apply patch",
        risk: "medium",
        options: ["Option A"],
        expiresAt: "2026-11-24T05:59:59.000Z",
      };
      const html = renderToStaticMarkup(
        React.createElement(InkadeI18nProvider, {
          locale: "en-US",
          children: React.createElement(ApprovalCard, { approval, onDecision: () => {} }),
        }),
      );
      expect(html).toContain('data-slot="approval-expired"');
      expect(html).toContain("Approval expired");
      expect(html).toContain("disabled=\"\"");
      expect(html).not.toContain("countdown paused");
    } finally {
      Date.now = origDateNow;
    }
  });

  it("morphs into compact confirmation row with Undo when already resolved", () => {
    const resolved: AgentPendingApproval = {
      id: asApprovalId("apr_2"),
      action: "Patch API section",
      risk: "medium",
      decision: "adjusted",
      decisionNote: "Keep intro unchanged",
      decidedAt: "2026-11-24T06:05:00.000Z",
    };

    const html = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(ApprovalCard, {
          approval: resolved,
          onDecision: () => {},
          onUndo: () => {},
        }),
      }),
    );

    expect(html).toContain('data-approval-decision="adjusted"');
    expect(html).toContain("Adjusted");
    expect(html).toContain("Keep intro unchanged");
    expect(html).toContain("Undo");
  });
});
