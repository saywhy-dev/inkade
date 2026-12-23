import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import {
  asBridgeSessionId,
  asEntityCommentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
} from "@inkade/core";
import { enUS, initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMentionExtension } from "../article/extensions/agent-mention.tsx";
import { InkadeRichText } from "../render/InkadeRichText.tsx";
import { flushEditorTasks, installEditorDomEnv, type EditorDomEnv } from "../test-utils/dom-env.ts";
import {
  applyAgentMentionSelection,
  buildAgentMentionCandidates,
  buildStructuredCommentReplyPayload,
  detectAgentMentionTrigger,
  extractAgentMentions,
  formatAgentMentionMarkdown,
  hasActiveAgentSurface,
  hasOnlineBridgeConsumer,
  resolveActiveAgentMentionBindingId,
} from "./agent-mention.ts";
import { MarginaliaReplyComposer } from "./MarginaliaReplyComposer.tsx";
import { AgentMentionPickerTriggerButton } from "./MarginaliaReplyParts.tsx";
import type { MarginaliaComposerSlotProps } from "./marginalia-slots.tsx";

function DeterministicTextareaSlot({
  ariaLabel,
  onChange,
  placeholder,
  value,
}: MarginaliaComposerSlotProps): React.ReactElement {
  return React.createElement("textarea", {
    "aria-label": ariaLabel ?? placeholder,
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value),
    placeholder,
    value,
  });
}

let domEnv: EditorDomEnv | null = null;
let root: Root | null = null;

beforeAll(() => {
  initInkadeI18n("en-US");
});

beforeEach(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

afterEach(async () => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  await flushEditorTasks();
  domEnv?.cleanup();
  domEnv = null;
});

function makeBinding(
  id: string,
  overrides: Partial<AdeThreadBinding> = {},
): AdeThreadBinding {
  const now = "2026-12-01T00:00:00.000Z";
  return {
    id: asThreadBindingId(id),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_default"),
    target: { entityType: "document", entityId: "doc_1" },
    anchor: null,
    adeKind: "codex",
    externalWorkspaceId: null,
    externalThreadId: `thr_${id}`,
    deepLink: null,
    title: "Codex Reviewer",
    status: "running",
    lastSummary: null,
    unreadResult: false,
    lastSyncedAt: now,
    createdAt: now,
    activities: [],
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
    targetTitle: null,
    createdByTokenId: null,
    tokenScopeSummary: null,
    runningSince: null,
    parentBindingId: null,
    progressSteps: [],
    pendingApproval: null,
    steeringQueue: [],
    ...overrides,
  };
}

describe("Structured @agent Mention (M5-02b)", () => {
  it("formats, extracts (skipping code fences), detects triggers, and produces Wake V2 mention payloads", () => {
    const running = makeBinding("bnd_run_1", { title: "Codex Reviewer", status: "running", adeKind: "codex" });
    const waiting = makeBinding("bnd_wait_1", { title: "Claude Planner", status: "waiting_input", adeKind: "claude-code" });
    const released = makeBinding("bnd_rel_1", { title: "Released Agent", status: "completed", releasedAt: "2026-12-01T01:00:00.000Z" });
    const canceled = makeBinding("bnd_can_1", { title: "Canceled Agent", status: "canceled" });

    const candidates = buildAgentMentionCandidates([released, running, canceled, waiting]);
    expect(candidates.map((c) => c.bindingId)).toEqual([waiting.id, running.id]);

    const filtered = buildAgentMentionCandidates([running, waiting], "codex");
    expect(filtered.map((c) => c.bindingId)).toEqual([running.id]);

    const trigger = detectAgentMentionTrigger("Please inspect @cod");
    expect(trigger).toEqual({ query: "cod", rangeFrom: 15, rangeTo: 19 });

    const applied = applyAgentMentionSelection({
      draft: "Please inspect @cod",
      trigger: trigger!,
      candidate: filtered[0]!,
    });
    expect(applied.nextDraft).toBe("Please inspect @[Codex Reviewer](binding:bnd_run_1) ");
    expect(applied.mentionBindingId).toBe(running.id);
    expect(applied.mentionAdeKind).toBe("codex");

    const mdWithCode = [
      applied.nextDraft,
      "`@[Fake](binding:bnd_fake_inline)`",
      "```md",
      "@[FakeFence](binding:bnd_fake_fence)",
      "```",
    ].join("\n");
    const mentions = extractAgentMentions(mdWithCode);
    expect(mentions).toHaveLength(1);
    expect(mentions[0]?.bindingId).toBe(running.id);

    const payload = buildStructuredCommentReplyPayload({
      bodyMarkdown: applied.nextDraft,
      bindings: [running, waiting],
    });
    expect(payload.mentionBindingId).toBe(running.id);
    expect(payload.mentionAdeKind).toBe("codex");
    expect(formatAgentMentionMarkdown({ label: "A[B]\nC", bindingId: "bnd_x" })).toBe(
      "@[A B C](binding:bnd_x)",
    );
  });

  it("roundtrips @[AgentName](binding:bnd_...) losslessly through AgentMentionExtension and MarkdownManager", () => {
    const manager = new MarkdownManager({
      extensions: [StarterKit, AgentMentionExtension],
    });
    const input = "Please check @[Codex Reviewer](binding:bnd_42) on section 3.";
    const parsed = manager.parse(input);
    const json = JSON.stringify(parsed);
    expect(json).toContain('"type":"agentMention"');
    expect(json).toContain('"bindingId":"bnd_42"');
    expect(json).toContain('"label":"Codex Reviewer"');

    const serialized = manager.serialize(parsed);
    expect(serialized).toContain("@[Codex Reviewer](binding:bnd_42)");
  });

  it("renders @[AgentName](binding:bnd_...) cleanly in InkadeRichText without stray @ prefix", () => {
    const html = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(InkadeRichText, {
          markdown: "Ping @[Codex Reviewer](binding:bnd_42) to verify.",
        }),
      }),
    );
    expect(html).toContain('data-ade-binding-id="bnd_42"');
    expect(html).toContain("@Codex Reviewer");
    expect(html).not.toContain("@@Codex Reviewer");
  });

  it("supports selecting an @agent mention inside MarginaliaReplyComposer and emits structured output", async () => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    const container = domEnv.container;
    root = createRoot(container);

    const binding = makeBinding("bnd_reply_1", {
      title: "Pi Agent",
      adeKind: "pi",
      status: "running",
    });
    const onlineSession = {
      id: asBridgeSessionId("brs_reply_1"),
      workspaceId: asWorkspaceId("ws_default"),
      harnessName: "pi",
      adeKind: "pi" as const,
      externalThreadId: binding.externalThreadId,
      workspacePath: null,
      pid: null,
      capabilities: {},
      status: "online" as const,
      lastSeenAt: "2026-12-01T00:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    let draft = "Please check @pi";
    const submitted: unknown[] = [];
    const onSubmitReply = mock((payload: unknown) => {
      submitted.push(payload);
      return Promise.resolve();
    });

    const renderComposer = async (
      sessions: readonly (typeof onlineSession)[] = [onlineSession],
      canSendToAgent = false,
    ) => {
      await act(async () => {
        root!.render(
          React.createElement(InkadeI18nProvider, {
            locale: "en-US",
            children: React.createElement(MarginaliaReplyComposer, {
              ComposerSlot: DeterministicTextareaSlot,
              bindings: [binding],
              boundThread: binding,
              canAddComment: true,
              canSendToAgent,
              commentId: asEntityCommentId("cmt_1"),
              isReplying: false,
              isSending: false,
              onDispatchToAgent: () => Promise.resolve(),
              onReplyDraftChange: (next) => {
                draft = next;
              },
              onSessionPickerOpenChange: () => undefined,
              onSubmitReply,
              onlineBridgeSessions: sessions,
              receiptSummary: null,
              replyDraft: draft,
              sessionPickerOpen: false,
            }),
          }),
        );
        await Promise.resolve();
      });
    };

    // Offline session hides @agent mention candidates and "Send to Agent" action.
    await renderComposer([], true);
    expect(
      container.querySelector(`[data-testid="marginalia-agent-mention-option-${binding.id}"]`),
    ).toBeNull();
    expect(container.textContent).not.toContain(enUS.reader.sendToAgent);

    // Matching online bridge session surfaces @agent candidates and "Send to Agent".
    await renderComposer([onlineSession], true);
    expect(container.textContent).toContain(enUS.reader.sendToAgent);

    const mentionOption = container.querySelector<HTMLButtonElement>(
      `[data-testid="marginalia-agent-mention-option-${binding.id}"]`,
    );
    expect(mentionOption).not.toBeNull();
    act(() => {
      mentionOption?.click();
    });
    expect(draft).toBe("Please check @[Pi Agent](binding:bnd_reply_1) ");

    await renderComposer();
    const replyButton = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Reply"),
    );
    expect(replyButton).toBeDefined();
    await act(async () => {
      replyButton?.click();
      await Promise.resolve();
    });

    expect(onSubmitReply).toHaveBeenCalledTimes(1);
    expect(submitted[0]).toMatchObject({
      bodyMarkdown: "Please check @[Pi Agent](binding:bnd_reply_1) ",
      mentionBindingId: binding.id,
      mentionAdeKind: "pi",
    });
  });

  it("switches to neutral reply placeholder when idle and auto-clears stale mentionBindingId when binding becomes inactive", async () => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    const container = domEnv.container;
    root = createRoot(container);

    const activeBinding = makeBinding("bnd_active_clear", {
      title: "Live Agent",
      adeKind: "codex",
      status: "running",
    });
    const releasedBinding = makeBinding("bnd_active_clear", {
      title: "Live Agent",
      adeKind: "codex",
      status: "completed",
      releasedAt: "2026-12-01T01:00:00.000Z",
    });
    const activeOnlineSession = {
      id: asBridgeSessionId("brs_active_clear"),
      workspaceId: asWorkspaceId("ws_default"),
      harnessName: "codex",
      adeKind: "codex" as const,
      externalThreadId: activeBinding.externalThreadId,
      workspacePath: null,
      pid: null,
      capabilities: {},
      status: "online" as const,
      lastSeenAt: "2026-12-01T00:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
    };

    expect(hasActiveAgentSurface([], [])).toBe(false);
    expect(hasActiveAgentSurface([releasedBinding], [])).toBe(false);
    expect(hasActiveAgentSurface([activeBinding], [])).toBe(false);
    expect(hasActiveAgentSurface([activeBinding], [activeOnlineSession])).toBe(true);
    expect(hasActiveAgentSurface([releasedBinding], [activeOnlineSession])).toBe(false);
    expect(resolveActiveAgentMentionBindingId(releasedBinding.id, [releasedBinding])).toBeNull();
    expect(
      buildStructuredCommentReplyPayload({
        bodyMarkdown: `Ping @[Live Agent](binding:${releasedBinding.id})`,
        selectedBindingId: releasedBinding.id,
        bindings: [releasedBinding],
      }).mentionBindingId,
    ).toBeUndefined();

    let draft = "Check @live";
    const submitted: Array<Record<string, unknown>> = [];
    const renderWithBindings = async (
      bindings: readonly AdeThreadBinding[],
      sessions: readonly (typeof activeOnlineSession)[] = [activeOnlineSession],
    ) => {
      await act(async () => {
        root!.render(
          React.createElement(InkadeI18nProvider, {
            locale: "en-US",
            children: React.createElement(MarginaliaReplyComposer, {
              ComposerSlot: DeterministicTextareaSlot,
              bindings,
              boundThread: null,
              canAddComment: true,
              canSendToAgent: false,
              commentId: asEntityCommentId("cmt_clear_1"),
              isReplying: false,
              isSending: false,
              onDispatchToAgent: () => Promise.resolve(),
              onReplyDraftChange: (next) => {
                draft = next;
              },
              onSessionPickerOpenChange: () => undefined,
              onSubmitReply: (payload) => {
                submitted.push(payload as unknown as Record<string, unknown>);
                return Promise.resolve();
              },
              onlineBridgeSessions: sessions,
              receiptSummary: null,
              replyDraft: draft,
              sessionPickerOpen: false,
            }),
          }),
        );
        await Promise.resolve();
      });
    };

    // Idle state (no online bridge sessions) renders neutral reply copy instead of Agent prompt
    await renderWithBindings([], []);
    expect(
      container.querySelector(`textarea[placeholder="${enUS.mobile.tasks.commentReplyPlaceholder}"]`),
    ).not.toBeNull();

    // Active binding with matching online session allows selecting mention
    await renderWithBindings([activeBinding], [activeOnlineSession]);
    const option = container.querySelector<HTMLButtonElement>(
      `[data-testid="marginalia-agent-mention-option-${activeBinding.id}"]`,
    );
    expect(option).not.toBeNull();
    act(() => {
      option?.click();
    });
    await renderWithBindings([activeBinding]);
    expect(container.querySelector('[data-testid="marginalia-selected-agent-mention"]')).not.toBeNull();

    // Transitioning binding to completed/released clears selected mention pill & omits stale bindingId on submit
    await renderWithBindings([releasedBinding]);
    expect(container.querySelector('[data-testid="marginalia-selected-agent-mention"]')).toBeNull();
    const replyButton = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Reply"),
    );
    await act(async () => {
      replyButton?.click();
      await Promise.resolve();
    });
    expect(submitted[0]?.mentionBindingId).toBeUndefined();
  });

  it("renders AgentMentionPickerTriggerButton without double @ and matches online consumers strictly", () => {
    const html = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(AgentMentionPickerTriggerButton, {
          onToggle: () => undefined,
          open: false,
        }),
      }),
    );
    const labelText = html.replace(/<[^>]+>/g, "").trim();
    expect(labelText).toBe("Agent");
    expect(labelText).not.toContain("@");

    const now = "2026-12-01T00:00:00.000Z";
    const session = {
      id: asBridgeSessionId("brs_1"),
      workspaceId: asWorkspaceId("ws_default"),
      harnessName: "codex",
      adeKind: "codex",
      externalThreadId: "thr_exact_1",
      workspacePath: null,
      pid: null,
      capabilities: {},
      status: "online" as const,
      lastSeenAt: now,
      createdAt: now,
    };
    expect(hasOnlineBridgeConsumer([], { adeKind: "codex", externalThreadId: "thr_exact_1" })).toBe(false);
    expect(hasOnlineBridgeConsumer([session], { adeKind: "codex", externalThreadId: "thr_other" })).toBe(false);
    expect(hasOnlineBridgeConsumer([session], { adeKind: "codex", externalThreadId: "thr_exact_1" })).toBe(true);
    expect(hasOnlineBridgeConsumer([{ ...session, status: "offline" }], { adeKind: "codex", externalThreadId: "thr_exact_1" })).toBe(false);
  });
});
