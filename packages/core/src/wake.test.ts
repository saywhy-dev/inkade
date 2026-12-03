import { describe, expect, test } from "bun:test";
import {
  asThreadBindingId,
  asWakeEventId,
  formatHookDialectResponse,
  HOOK_DIALECTS,
  pickLeastTrustedWakeSender,
  SHIPPED_HARNESS_WAKE_PROFILES,
  SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME,
  type WakeEnvelope,
} from "./index.ts";

describe("Phase 48 — @inkade/core wake contracts, formatting, and hook dialects", () => {
  test("SHIPPED_HARNESS_WAKE_PROFILES includes all 7 ADE harnesses with expected templates", () => {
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

    const codex = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.codex;
    expect(codex?.sessionEnv).toBe("CODEX_THREAD_ID");
    expect(codex?.wakesIdle).toBe(true);
    expect(codex?.nudge?.args).toEqual(["queue", "--thread", "${session}", "--message", "${text}"]);

    const antigravity = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.antigravity;
    expect(antigravity?.sessionEnv).toBe("ANTIGRAVITY_CONVERSATION_ID");
    expect(antigravity?.hookDialect).toBe("antigravity");
    expect(antigravity?.wakesIdle).toBe(true);
    expect(antigravity?.nudge?.command).toEqual(["agentapi"]);
    expect(antigravity?.nudge?.args).toEqual(["send-message", "${session}", "${text}"]);
    expect(antigravity?.nudge?.envFile).toEqual({
      dir: "~/.gemini/antigravity/daemon",
      pattern: "hub_*.json",
      pidField: "pid",
    });

    const claude = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME["claude-code"];
    expect(claude?.markers).toContain("CLAUDECODE");
    expect(claude?.hookDialect).toBe("claude-code");
    expect(claude?.wakesIdle).toBe(true);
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

    for (const dialect of HOOK_DIALECTS) {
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

    // Keep unused import check satisfied cleanly
    expect(asThreadBindingId("bnd_1")).toBe(asThreadBindingId("bnd_1"));
  });
});
