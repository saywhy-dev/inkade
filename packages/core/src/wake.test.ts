import { describe, expect, test } from "bun:test";
import { asEntityCommentId, asTaskId, asThreadBindingId, asWakeEventId, asWorkspaceId } from "./ids.ts";
import {
  CANCEL_ACK_TIMEOUTS_BY_LEVEL,
  formatHookDialectResponse,
  HOOK_DIALECTS,
  MAX_WAKE_HOP,
  pickLeastTrustedWakeSender,
  pollWakeEventsInputSchema,
  resolveCancelAckTimeoutMs,
  resolveMentionTarget,
  SHIPPED_HARNESS_WAKE_PROFILES,
  SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME,
  shouldSkipWakeLoop,
  threadWakeEventRecordSchema,
  WAKE_REASONS,
  wakeEnvelopeSchema,
  wakeSourcePayloadSchema,
  type ThreadWakeEventRecord,
  type WakeEnvelope,
} from "./wake.ts";

describe("@inkade/core Wake V2 contracts, cancel timeouts, mention routing, and hook dialects", () => {
  test("SHIPPED_HARNESS_WAKE_PROFILES and CANCEL_ACK_TIMEOUTS_BY_LEVEL cover all 7 harnesses across 4 dialects + L3 pi", () => {
    const names = SHIPPED_HARNESS_WAKE_PROFILES.map((p) => p.name);
    expect(names).toEqual([
      "claude-code",
      "codex",
      "cursor",
      "copilot",
      "antigravity",
      "opencode",
      "pi",
    ]);

    expect(CANCEL_ACK_TIMEOUTS_BY_LEVEL).toEqual({
      L1: 30_000,
      L2: 120_000,
      L3: 600_000,
    });
    expect(resolveCancelAckTimeoutMs("claude-code")).toBe(30_000);
    expect(resolveCancelAckTimeoutMs("codex")).toBe(30_000);
    expect(resolveCancelAckTimeoutMs("antigravity")).toBe(30_000);
    expect(resolveCancelAckTimeoutMs("cursor")).toBe(120_000);
    expect(resolveCancelAckTimeoutMs("copilot")).toBe(120_000);
    expect(resolveCancelAckTimeoutMs("opencode")).toBe(120_000);
    expect(resolveCancelAckTimeoutMs("pi")).toBe(600_000);
    expect(resolveCancelAckTimeoutMs("  Claude-Code  ")).toBe(30_000);
    expect(resolveCancelAckTimeoutMs("unknown-harness")).toBe(600_000);
    expect(resolveCancelAckTimeoutMs(null)).toBe(600_000);

    const pi = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.pi;
    expect(pi?.level).toBe("L3");
    expect(pi?.hookDialect).toBeUndefined();
    expect(pi?.wakesIdle).toBe(false);
  });

  test("WAKE_REASONS and wake V2 schemas validate EntityRef targets and reject v1 protocol kind", () => {
    expect(MAX_WAKE_HOP).toBe(2);
    expect(WAKE_REASONS.values).toContain("comment_mention");
    expect(WAKE_REASONS.values).toContain("task_delegated");
    expect(WAKE_REASONS.values).toContain("cancel_requested");

    const sourcePayload = wakeSourcePayloadSchema.parse({
      kind: "inkade.wake.v2",
      wakeId: asWakeEventId("wke_1"),
      reason: "comment_mention",
      senderKind: "owner",
      senderName: "Euan",
      senderPrincipalId: "usr_owner_1",
      target: { entityType: "task", entityId: asTaskId("tsk_1") },
      targetTitle: "Ship Kernel V2",
      commentId: asEntityCommentId("cmt_1"),
      bindingId: asThreadBindingId("bnd_1"),
      rootWakeId: asWakeEventId("wke_root"),
      summary: "Please update migration order",
      createdAt: "2026-12-11T10:00:00.000Z",
    });
    expect(sourcePayload.kind).toBe("inkade.wake.v2");
    expect(sourcePayload.hop).toBe(0);
    expect(sourcePayload.target).toEqual({ entityType: "task", entityId: "tsk_1" });

    expect(
      wakeSourcePayloadSchema.safeParse({
        ...sourcePayload,
        kind: ["inkade", "wake", "v1"].join("."),
      }).success,
    ).toBe(false);

    const envelope: ThreadWakeEventRecord = wakeEnvelopeSchema.parse({
      id: asWakeEventId("wke_1"),
      workspaceId: asWorkspaceId("ws_1"),
      bindingId: asThreadBindingId("bnd_1"),
      target: { entityType: "task", entityId: asTaskId("tsk_1") },
      targetTitle: "Ship Kernel V2",
      commentId: asEntityCommentId("cmt_1"),
      rootWakeId: asWakeEventId("wke_root"),
      senderPrincipalId: "usr_owner_1",
      targetTrashedAt: null,
      targetAdeKind: "claude-code",
      targetExternalThreadId: "thr_1",
      targetWorkspacePath: "/repo",
      senderKind: "owner",
      senderName: "Euan",
      reason: "task_delegated",
      summary: "Handle M1",
      formattedPromptText: "Delegate task INK-1",
      sourcePayload,
      deliveryStatus: "pending",
      attemptCount: 0,
      createdAt: "2026-12-11T10:00:00.000Z",
      deliveredAt: null,
      ackedAt: null,
    });
    expect(envelope.hop).toBe(0);
    expect(threadWakeEventRecordSchema.parse(envelope).target.entityType).toBe("task");

    const pollParsed = pollWakeEventsInputSchema.parse({
      targetType: "task",
      targetId: "tsk_1",
      limit: 10,
    });
    expect(pollParsed.targetType).toBe("task");
    expect(pollParsed.targetId).toBe("tsk_1");
  });

  test("resolveMentionTarget enforces strict 3-tier non-broadcasting routing", () => {
    const b1 = asThreadBindingId("bnd_task_delegate");
    const b2 = asThreadBindingId("bnd_project_lead");

    expect(
      resolveMentionTarget({
        delegatedBindingId: b1,
        projectLeadBindingId: b2,
      }),
    ).toEqual({
      kind: "routed",
      tier: "task_delegate",
      bindingId: b1,
    });

    expect(
      resolveMentionTarget({
        delegatedBinding: { id: b1, status: "completed", releasedAt: null },
        projectLeadBinding: { id: b2, status: "running", releasedAt: null },
      }),
    ).toEqual({
      kind: "routed",
      tier: "project_lead",
      bindingId: b2,
    });

    expect(
      resolveMentionTarget({
        delegatedBindingId: b1,
        delegatedBindingActive: false,
        projectLeadBinding: { id: b2, status: "running", releasedAt: "2026-12-11T09:00:00.000Z" },
      }),
    ).toEqual({
      kind: "skipped",
      reason: "no_active_agent",
    });

    expect(resolveMentionTarget({})).toEqual({
      kind: "skipped",
      reason: "no_active_agent",
    });
  });

  test("shouldSkipWakeLoop guards hop depth and recent root hop ceiling", () => {
    expect(shouldSkipWakeLoop({ hop: 0, recentRootHops: 0 })).toBe(false);
    expect(shouldSkipWakeLoop({ hop: 1, recentRootHops: 2 })).toBe(false);
    expect(shouldSkipWakeLoop({ hop: 2, recentRootHops: 0 })).toBe(true);
    expect(shouldSkipWakeLoop({ hop: 3, recentRootHops: 1 })).toBe(true);
    expect(shouldSkipWakeLoop({ hop: 0, recentRootHops: 3 })).toBe(true);
    expect(shouldSkipWakeLoop({ hop: 1, recentRootHops: 4 })).toBe(true);
  });

  test("pickLeastTrustedWakeSender downgrades coalesced trust deterministically", () => {
    expect(pickLeastTrustedWakeSender("owner", "owner")).toBe("owner");
    expect(pickLeastTrustedWakeSender("owner", "system")).toBe("system");
    expect(pickLeastTrustedWakeSender("owner", "collaborator")).toBe("collaborator");
    expect(pickLeastTrustedWakeSender("collaborator", "owner")).toBe("collaborator");
    expect(pickLeastTrustedWakeSender("system", "collaborator")).toBe("collaborator");
  });

  test("formatHookDialectResponse returns exact dialect structures across all 4 built-in dialects", () => {
    const sampleWakes: readonly Pick<WakeEnvelope, "id" | "formattedPromptText" | "summary">[] = [
      {
        id: asWakeEventId("wke_1"),
        summary: "Adjust section 2",
        formattedPromptText: "From: Euan (owner)\nAdjust section 2",
      },
    ];

    for (const dialect of HOOK_DIALECTS.values) {
      expect(formatHookDialectResponse(dialect, "SessionStart", [])).toEqual({});
    }

    expect(formatHookDialectResponse("claude-code", "SessionStart", sampleWakes)).toEqual({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: "From: Euan (owner)\nAdjust section 2",
      },
    });
    expect(formatHookDialectResponse("claude-code", "Stop", sampleWakes)).toEqual({
      decision: "block",
      reason: "From: Euan (owner)\nAdjust section 2",
    });

    expect(formatHookDialectResponse("cursor", "postToolUse", sampleWakes)).toEqual({
      additional_context: "From: Euan (owner)\nAdjust section 2",
    });
    expect(formatHookDialectResponse("cursor", "stop", sampleWakes)).toEqual({
      followup_message: "From: Euan (owner)\nAdjust section 2",
    });

    expect(formatHookDialectResponse("copilot", "sessionStart", sampleWakes)).toEqual({
      additionalContext: "From: Euan (owner)\nAdjust section 2",
    });
    expect(formatHookDialectResponse("copilot", "userPromptTransformed", sampleWakes)).toEqual({
      modifiedTransformedPrompt: "From: Euan (owner)\nAdjust section 2",
    });
    expect(formatHookDialectResponse("copilot", "agentStop", sampleWakes)).toEqual({
      decision: "block",
      reason: "From: Euan (owner)\nAdjust section 2",
    });

    expect(formatHookDialectResponse("antigravity", "PreInvocation", sampleWakes)).toEqual({
      injectSteps: [
        {
          role: "system",
          content: "From: Euan (owner)\nAdjust section 2",
          wakeId: "wke_1",
        },
      ],
    });
    expect(formatHookDialectResponse("antigravity", "Stop", sampleWakes)).toEqual({
      decision: "continue",
      reason: "From: Euan (owner)\nAdjust section 2",
    });
  });
});
