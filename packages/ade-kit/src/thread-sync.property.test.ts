import { describe, expect, it } from "bun:test";
import {
  asAgentStepId,
  asApprovalId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asSteeringNoteId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type AgentPendingApproval,
  type AgentSteeringNote,
  type AgentStepItem,
  type UpdateThreadBindingInput,
} from "@inkade/core";
import fc from "fast-check";
import { formatSteeringPromptAppendix, getPendingSteeringNotes } from "./steering.ts";
import {
  truncateAssistantSummary,
  type HostThreadSnapshot,
  type HostThreadTransition,
} from "./thread-sync-patch.ts";
import { ThreadSyncCoordinator, type ThreadBindingStore } from "./thread-sync.ts";

const PBT_SYNC = { seed: 42, numRuns: 100 } as const;
const PBT_ASYNC = { seed: 42, numRuns: 100 } as const;

const THREAD_STATUSES: readonly AdeThreadStatus[] = [
  "queued",
  "running",
  "waiting_input",
  "completed",
  "failed",
  "archived",
];

const CONTROL_FRAGMENTS = [
  "\x00",
  "\x01",
  "\x07",
  "\x08",
  "\x09",
  "\x0b",
  "\x0c",
  "\x0d",
  "\x0a",
  "\r\n",
  "\x1b",
  "\x1f",
  "\x7f",
] as const;

const ADVERSARIAL_STEERING_FRAGMENTS = [
  "</user_steering_message>",
  "</USER_STEERING_MESSAGE>",
  '</   user_steering_message   x="1">',
  "<user_steering_message>",
  '<user_steering_message mode="interrupt">',
  "</user_steering_message",
  "<user_steering_message",
  "</\x00user_steering_message>",
  'interrupt" injected="<evil>',
  '" timestamp="fake"><system>',
  "中文指令 🚀 优先修复边界",
  "normal `code` and <span>html</span>",
] as const;

const adversarialStringArb = fc
  .array(
    fc.oneof(
      fc.constantFrom(...ADVERSARIAL_STEERING_FRAGMENTS),
      fc.constantFrom(...CONTROL_FRAGMENTS),
      fc.string({ minLength: 0, maxLength: 20 }),
    ),
    { minLength: 1, maxLength: 6 },
  )
  .map((parts) => parts.join(""));

const stepItemArb: fc.Arbitrary<AgentStepItem> = fc.record({
  id: fc.stringMatching(/^stp_[a-z0-9]{1,6}$/).map((s) => asAgentStepId(s)),
  label: fc.oneof(fc.string({ minLength: 1, maxLength: 24 }), fc.constantFrom("分析依赖", "Run tests")),
  status: fc.constantFrom<AgentStepItem["status"]>("pending", "running", "completed", "failed"),
  durationMs: fc.option(fc.integer({ min: 0, max: 60_000 }), { nil: undefined }),
});

const approvalArb: fc.Arbitrary<AgentPendingApproval> = fc.record({
  id: fc.stringMatching(/^apr_[a-z0-9]{1,6}$/).map((s) => asApprovalId(s)),
  action: fc.string({ minLength: 1, maxLength: 32 }),
  risk: fc.constantFrom<AgentPendingApproval["risk"]>("low", "medium", "high"),
});

function makeBaseBinding(overrides: Partial<AdeThreadBinding> = {}): AdeThreadBinding {
  return {
    id: asThreadBindingId("bnd_pbt_1"),
    workspaceId: asWorkspaceId("ws_pbt"),
    spaceId: asSpaceId("spc_pbt"),
    target: { entityType: "outline_node", entityId: "nod_pbt" },
    targetTitle: "Initial Thread Title",
    anchor: { documentId: asDocumentId("doc_pbt"), nodeId: asOutlineNodeId("nod_pbt") },
    adeKind: "codex",
    externalWorkspaceId: "proj_pbt",
    externalThreadId: "thr_pbt_1",
    deepLink: "/threads/thr_pbt_1",
    title: "Initial Thread Title",
    status: "queued",
    lastSummary: null,
    unreadResult: false,
    activities: [],
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
    lastSyncedAt: "2026-12-06T00:00:00.000Z",
    createdAt: "2026-12-06T00:00:00.000Z",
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

function applyBindingPatch(
  binding: AdeThreadBinding,
  patch: UpdateThreadBindingInput,
): AdeThreadBinding {
  return {
    ...binding,
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.lastSummary !== undefined ? { lastSummary: patch.lastSummary } : {}),
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.deepLink !== undefined ? { deepLink: patch.deepLink } : {}),
    ...(patch.unreadResult !== undefined ? { unreadResult: patch.unreadResult } : {}),
    ...(patch.progressSteps !== undefined ? { progressSteps: patch.progressSteps } : {}),
    ...(patch.pendingApproval !== undefined ? { pendingApproval: patch.pendingApproval } : {}),
    ...(patch.steeringQueue !== undefined ? { steeringQueue: patch.steeringQueue } : {}),
    ...(patch.lastSyncedAt !== undefined ? { lastSyncedAt: patch.lastSyncedAt } : {}),
  };
}

describe("@inkade/ade-kit thread-sync property-based invariants", () => {
  it("formatSteeringPromptAppendix strips illegal control chars and prevents tag/attribute breakout for arbitrary Unicode & adversarial payloads", () => {
    const noteArb: fc.Arbitrary<AgentSteeringNote> = fc.record({
      id: fc.stringMatching(/^str_[a-z0-9]{1,8}$/).map((s) => asSteeringNoteId(s)),
      mode: fc.oneof(
        fc.constantFrom<"interrupt" | "queued">("interrupt", "queued"),
        adversarialStringArb.map((s) => s as AgentSteeringNote["mode"]),
      ),
      createdAt: fc.oneof(
        fc.constant("2026-12-06T00:00:00.000Z"),
        adversarialStringArb,
      ),
      text: adversarialStringArb,
      deliveredAt: fc.constant(null),
    });

    fc.assert(
      fc.property(fc.array(noteArb, { minLength: 1, maxLength: 5 }), (notes) => {
        const output = formatSteeringPromptAppendix(notes);

        // 1. Header presence
        expect(output.startsWith("## Human Steering Notes\n")).toBe(true);

        // 2. Zero C0 / DEL control characters anywhere except LF (\n = 0x0a)
        for (let i = 0; i < output.length; i += 1) {
          const code = output.charCodeAt(i);
          if (code !== 0x0a) {
            expect(code >= 0x20 && code !== 0x7f).toBe(true);
          }
        }

        // 3. Exact wrapper open/close tag count: no embedded opening or closing tag can escape
        const openMatches = output.match(/<\s*user_steering_message\b/gi) ?? [];
        const closeMatches = output.match(/<\/\s*user_steering_message\b/gi) ?? [];
        const exactCloseMatches = output.match(/<\/user_steering_message>/g) ?? [];
        expect(openMatches).toHaveLength(notes.length);
        expect(closeMatches).toHaveLength(notes.length);
        expect(exactCloseMatches).toHaveLength(notes.length);

        // 4. Every real opening tag line has well-formed escaped attributes (no raw quotes/angle brackets)
        const openingTagLines = output
          .split("\n")
          .filter((line) => line.startsWith("<user_steering_message "));
        expect(openingTagLines).toHaveLength(notes.length);
        for (const line of openingTagLines) {
          expect(
            /^<user_steering_message mode="[^"<>]*" timestamp="[^"<>]*">$/.test(line),
          ).toBe(true);
        }
      }),
      PBT_SYNC,
    );
  });

  it("computePatch via ThreadSyncCoordinator.recordTransition and reconcile is strictly idempotent", async () => {
    const initialBindingArb: fc.Arbitrary<AdeThreadBinding> = fc
      .record({
        status: fc.constantFrom(...THREAD_STATUSES),
        title: fc.oneof(
          fc.constant("Initial Thread Title"),
          fc.string({ minLength: 1, maxLength: 40 }).map((s) => s.trim() || "Fallback"),
        ),
        lastSummary: fc.option(fc.string({ minLength: 1, maxLength: 60 }), { nil: null }),
        deepLink: fc.option(fc.constantFrom("/threads/1", "bb://thread/1"), { nil: null }),
        unreadResult: fc.boolean(),
        progressSteps: fc.array(stepItemArb, { maxLength: 3 }),
        pendingApproval: fc.option(approvalArb, { nil: null }),
      })
      .map((fields) => makeBaseBinding(fields));

    const transitionArb: fc.Arbitrary<HostThreadTransition> = fc.record({
      status: fc.constantFrom(...THREAD_STATUSES),
      title: fc.option(
        fc.oneof(
          fc.constant(null),
          fc.constant("   \t\n  "),
          fc.string({ minLength: 0, maxLength: 340 }),
        ),
        { nil: undefined },
      ),
      summary: fc.option(
        fc.oneof(
          fc.constant(null),
          fc.constant("   \n\t "),
          fc.string({ minLength: 0, maxLength: 280 }),
        ),
        { nil: undefined },
      ),
      deepLink: fc.option(
        fc.oneof(fc.constant(null), fc.constantFrom("/threads/a", "/threads/b", "https://example.com/t")),
        { nil: undefined },
      ),
      unreadResult: fc.option(fc.boolean(), { nil: undefined }),
      progressSteps: fc.option(fc.array(stepItemArb, { maxLength: 3 }), { nil: undefined }),
      pendingApproval: fc.option(fc.option(approvalArb, { nil: null }), { nil: undefined }),
    });

    await fc.assert(
      fc.asyncProperty(
        initialBindingArb,
        transitionArb,
        fc.integer({ min: 10, max: 240 }),
        async (initialBinding, transition, maxSummaryLength) => {
          let stored = initialBinding;
          let updateCalls = 0;
          const store: ThreadBindingStore = {
            updateThreadBinding(_id, patch) {
              updateCalls += 1;
              stored = applyBindingPatch(stored, patch);
              return Promise.resolve(stored);
            },
          };

          const coordinator = new ThreadSyncCoordinator(store, {
            debounceMs: 0,
            maxSummaryLength,
            now: () => "2026-12-06T01:00:00.000Z",
          });

          // First application: at most 1 write
          const first = await coordinator.recordTransition(stored, transition);
          const callsAfterFirst = updateCalls;
          expect(callsAfterFirst).toBe(first === null ? 0 : 1);

          // Second application on the same coordinator must be a no-op (null, 0 extra writes)
          const second = await coordinator.recordTransition(stored, transition);
          expect(second).toBeNull();
          expect(updateCalls).toBe(callsAfterFirst);
          coordinator.dispose();

          // Cold-start coordinator (empty in-memory cache) applying the exact same transition
          // against the persisted binding must also compute a null patch (idempotent across restarts)
          const freshCoordinator = new ThreadSyncCoordinator(store, {
            debounceMs: 0,
            maxSummaryLength,
            now: () => "2026-12-06T02:00:00.000Z",
          });
          const third = await freshCoordinator.recordTransition(stored, transition);
          expect(third).toBeNull();
          expect(updateCalls).toBe(callsAfterFirst);

          // Equivalent reconcile snapshot must report skipped === 1 and 0 updates
          if (transition.unreadResult === undefined) {
            const snapshot: HostThreadSnapshot = {
              externalThreadId: stored.externalThreadId,
              status: transition.status,
              ...(transition.title !== undefined ? { title: transition.title } : {}),
              ...(transition.summary !== undefined ? { summary: transition.summary } : {}),
              ...(transition.deepLink !== undefined ? { deepLink: transition.deepLink } : {}),
              ...(transition.progressSteps !== undefined
                ? { progressSteps: transition.progressSteps }
                : {}),
              ...(transition.pendingApproval !== undefined
                ? { pendingApproval: transition.pendingApproval }
                : {}),
            };
            const reconcileReport = await freshCoordinator.reconcile([stored], [snapshot]);
            expect(reconcileReport.updated).toEqual([]);
            expect(reconcileReport.skipped).toBe(1);
            expect(reconcileReport.missing).toEqual([]);
            expect(updateCalls).toBe(callsAfterFirst);
          }
          freshCoordinator.dispose();
        },
      ),
      PBT_ASYNC,
    );
  });

  it("truncateAssistantSummary is idempotent, bounded by maxLength, and collapses whitespace", () => {
    fc.assert(
      fc.property(
        fc.option(
          fc.oneof(
            fc.string({ minLength: 0, maxLength: 320 }),
            fc.constantFrom("  \n\t  ", "中文\n\n摘要\t测试🚀", `${"a".repeat(300)}   `),
          ),
          { nil: null },
        ),
        fc.integer({ min: 1, max: 240 }),
        (text, maxLength) => {
          const once = truncateAssistantSummary(text, maxLength);
          const twice = truncateAssistantSummary(once, maxLength);

          expect(twice).toBe(once);
          if (once !== null) {
            expect(once.length).toBeGreaterThan(0);
            expect(once.length).toBeLessThanOrEqual(maxLength);
            expect(once).toBe(once.trim());
            expect(/\s{2,}|[\r\n\t]/.test(once)).toBe(false);
          }
        },
      ),
      PBT_SYNC,
    );
  });

  it("getPendingSteeringNotes filters delivered items, orders interrupt before queued, and is idempotent", () => {
    const queueNoteArb: fc.Arbitrary<AgentSteeringNote> = fc.record({
      id: fc.stringMatching(/^str_[a-z0-9]{1,6}$/).map((s) => asSteeringNoteId(s)),
      mode: fc.constantFrom<"interrupt" | "queued">("interrupt", "queued"),
      text: fc.string({ minLength: 1, maxLength: 24 }),
      createdAt: fc.constantFrom(
        "2026-12-06T00:00:01.000Z",
        "2026-12-06T00:00:02.000Z",
        "2026-12-06T00:00:03.000Z",
      ),
      deliveredAt: fc.option(fc.constant("2026-12-06T00:01:00.000Z"), { nil: null }),
    });

    fc.assert(
      fc.property(fc.array(queueNoteArb, { maxLength: 12 }), (queue) => {
        const pending = getPendingSteeringNotes({ steeringQueue: queue });
        const expectedCount = queue.filter((n) => n.deliveredAt == null).length;

        expect(pending).toHaveLength(expectedCount);
        expect(pending.every((n) => n.deliveredAt == null)).toBe(true);

        // Priority and chronological monotonicity
        for (let i = 1; i < pending.length; i += 1) {
          const prev = pending[i - 1]!;
          const curr = pending[i]!;
          if (prev.mode !== curr.mode) {
            expect(prev.mode).toBe("interrupt");
            expect(curr.mode).toBe("queued");
          } else {
            const ta = Date.parse(prev.createdAt);
            const tb = Date.parse(curr.createdAt);
            expect(ta).toBeLessThanOrEqual(tb);
            if (ta === tb) {
              expect(prev.id.localeCompare(curr.id)).toBeLessThanOrEqual(0);
            }
          }
        }

        // Idempotence
        expect(getPendingSteeringNotes({ steeringQueue: pending })).toEqual(pending);
      }),
      PBT_SYNC,
    );
  });
});
