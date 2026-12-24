import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asBridgeSessionId,
  asDocumentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type RevisionDiffHunk,
  type RevisionDiffResult,
  type SuggestionHunk,
} from "@inkade/core";
import { enUS, InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  DiffViewer,
  InlineTrackChangesViewer,
  ReviewHeaderBar,
  ReviewKeyboardLegend,
} from "../../index.ts";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes(text),
  );
}

const SAMPLE_HUNK: RevisionDiffHunk = {
  oldStart: 1,
  oldLines: 2,
  newStart: 1,
  newLines: 2,
  lines: [" context line", "-old line", "+new line"],
};

const SAMPLE_DIFF: RevisionDiffResult = {
  additions: 1,
  deletions: 1,
  hunks: [SAMPLE_HUNK],
  unifiedPatch: "@@ -1,2 +1,2 @@\n context line\n-old line\n+new line\n",
};

describe("Track changes UI components", () => {
  let domEnv: EditorDomEnv | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    if (root) {
      const current = root;
      root = null;
      await act(async () => {
        current.unmount();
        await Promise.resolve();
      });
    }
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("renders DiffViewer empty state, mode toggle, hunk decisions, rework form, and restore/close actions", async () => {
    const emptyRoot = createRoot(domEnv!.container);
    root = emptyRoot;

    const emptyDiff: RevisionDiffResult = {
      additions: 0,
      deletions: 0,
      hunks: [],
      unifiedPatch: "",
    };

    await act(async () => {
      emptyRoot.render(
        <InkadeI18nProvider locale="en-US">
          <DiffViewer diff={emptyDiff} />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(domEnv!.container.textContent).toContain(enUS.diff.noChangesTitle);
    expect(domEnv!.container.textContent).toContain(enUS.diff.noChangesDesc);
    expect(domEnv!.container.textContent).toContain(enUS.diff.defaultOldLabel);
    expect(domEnv!.container.textContent).toContain(enUS.diff.defaultNewLabel);

    const accepted: number[] = [];
    const rejected: number[] = [];
    const reworks: Array<{ index: number; comment: string }> = [];
    let switchedToInline = 0;
    let restored = 0;
    let closed = 0;

    await act(async () => {
      emptyRoot.render(
        <InkadeI18nProvider locale="en-US">
          <DiffViewer
            changeSummary="Tightened executive phrasing"
            defaultMode="unified"
            diff={SAMPLE_DIFF}
            hunkDecisions={{ 0: "pending" }}
            newLabel="r2"
            oldLabel="r1"
            onAcceptHunk={(idx) => accepted.push(idx)}
            onClose={() => {
              closed += 1;
            }}
            onCommentReworkHunk={(idx, _hunk, comment) => reworks.push({ index: idx, comment })}
            onRejectHunk={(idx) => rejected.push(idx)}
            onRestore={() => {
              restored += 1;
            }}
            onSwitchToInline={() => {
              switchedToInline += 1;
            }}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(domEnv!.container.textContent).toContain("+1");
    expect(domEnv!.container.textContent).toContain("-1");
    expect(domEnv!.container.textContent).toContain("Tightened executive phrasing");

    expect(findButtonByText(domEnv!.container, enUS.diff.acceptHunk)?.getAttribute("aria-pressed")).toBe("false");
    expect(findButtonByText(domEnv!.container, enUS.diff.rejectHunk)?.getAttribute("aria-pressed")).toBe("false");
    expect(findButtonByText(domEnv!.container, enUS.diff.commentRework)?.getAttribute("aria-pressed")).toBe("false");

    await act(async () => {
      findButtonByText(domEnv!.container, enUS.diff.split)?.click();
      findButtonByText(domEnv!.container, enUS.diff.unified)?.click();
      findButtonByText(domEnv!.container, enUS.reader.inlineSuggestions)?.click();
      findButtonByText(domEnv!.container, enUS.diff.restoreVersion)?.click();
      findButtonByText(domEnv!.container, enUS.diff.acceptHunk)?.click();
      findButtonByText(domEnv!.container, enUS.diff.rejectHunk)?.click();
      findButtonByText(domEnv!.container, enUS.diff.commentRework)?.click();
      await Promise.resolve();
    });

    expect(findButtonByText(domEnv!.container, enUS.diff.commentRework)?.getAttribute("aria-pressed")).toBe("true");
    const reworkInput = domEnv!.container.querySelector<HTMLInputElement>(
      `input[placeholder="${enUS.diff.reworkPlaceholder}"]`,
    );
    expect(reworkInput).not.toBeNull();
    const reworkFormNode = reworkInput?.closest("form");
    expect(reworkFormNode).not.toBeNull();
    const cancelReworkBtn = reworkFormNode ? findButtonByText(reworkFormNode, enUS.common.cancel) : undefined;
    expect(cancelReworkBtn).toBeDefined();

    await act(async () => {
      setNativeInputValue(reworkInput!, "Keep technical term");
      await Promise.resolve();
    });

    const reworkForm = reworkInput!.closest("form");
    expect(reworkForm).not.toBeNull();
    await act(async () => {
      reworkForm!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const closeBtn =
      domEnv!.container.querySelector<HTMLButtonElement>(
        `button[aria-label="${enUS.diff.closeComparison}"]`,
      ) ?? findButtonByText(domEnv!.container, enUS.diff.closeComparison);
    await act(async () => {
      closeBtn?.click();
      await Promise.resolve();
    });

    expect(accepted).toEqual([0]);
    expect(rejected).toEqual([0]);
    expect(reworks).toEqual([{ index: 0, comment: "Keep technical term" }]);
    expect(switchedToInline).toBe(1);
    expect(restored).toBe(1);
    expect(closed).toBe(1);
  });

  it("handles InlineTrackChangesViewer hunk review, undo, keyboard shortcuts, rework comments, and apply", async () => {
    const viewRoot = createRoot(domEnv!.container);
    root = viewRoot;

    const oldMd = "First paragraph original.\n\nSecond paragraph original.\n";
    const newMd = "First paragraph revised.\n\nSecond paragraph revised.\n";
    const applied: string[] = [];
    const comments: Array<{ hunkId: string; comment: string }> = [];
    let switchedCode = 0;
    let prevDocs = 0;
    let nextDocs = 0;
    let closed = 0;

    await act(async () => {
      viewRoot.render(
        <InkadeI18nProvider locale="en-US">
          <InlineTrackChangesViewer
            changeSummary="Updated both sections"
            enableKeyboardShortcuts
            navigationKeys="jk"
            newLabel="Draft"
            newMarkdown={newMd}
            oldLabel="Saved"
            oldMarkdown={oldMd}
            onApplyResolvedMarkdown={(resolved) => applied.push(resolved)}
            onClose={() => {
              closed += 1;
            }}
            onCommentRework={(hunk: SuggestionHunk, comment) =>
              comments.push({ hunkId: hunk.id, comment })
            }
            onNextDocument={() => {
              nextDocs += 1;
            }}
            onPrevDocument={() => {
              prevDocs += 1;
            }}
            onSwitchToCodeDiff={() => {
              switchedCode += 1;
            }}
            queuePosition={2}
            queueTotal={3}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const cards = () =>
      [...domEnv!.container.querySelectorAll<HTMLDivElement>("[data-hunk-id]")];
    expect(cards().length).toBeGreaterThanOrEqual(2);
    expect(cards()[0]?.dataset.hunkActive).toBe("true");
    expect(domEnv!.container.textContent).toContain("Saved → Draft");

    // Keyboard shortcuts: j (next), y (accept hunk 1), k (prev), n (reject hunk 0), z (undo)
    await act(async () => {
      domEnv!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
      await Promise.resolve();
    });
    expect(cards()[1]?.dataset.hunkActive).toBe("true");

    await act(async () => {
      domEnv!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "y", bubbles: true }));
      await Promise.resolve();
    });
    expect(cards()[1]?.dataset.hunkDecision).toBe("accepted");
    const liveRegion = domEnv!.container.querySelector('[data-testid="track-changes-live-region"]');
    expect(liveRegion?.getAttribute("aria-live")).toBe("polite");
    expect(liveRegion?.textContent).toContain("Accepted change 2");

    await act(async () => {
      domEnv!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true }));
      await Promise.resolve();
    });
    expect(cards()[1]?.dataset.hunkDecision).toBe("pending");
    expect(liveRegion?.textContent).toContain(enUS.reader.hunkUndoneAnnouncement);

    await act(async () => {
      domEnv!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true }));
      await Promise.resolve();
      domEnv!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
      await Promise.resolve();
    });
    expect(cards()[0]?.dataset.hunkDecision).toBe("rejected");

    // Toggle rework comment form on first card and submit
    const card0 = cards()[0]!;
    await act(async () => {
      findButtonByText(card0, enUS.reader.commentRework)?.click();
      await Promise.resolve();
    });
    const inlineInput = card0.querySelector<HTMLInputElement>(
      `input[placeholder="${enUS.diff.reworkPlaceholder}"]`,
    );
    expect(inlineInput).not.toBeNull();
    await act(async () => {
      setNativeInputValue(inlineInput!, "Clarify first sentence");
      await Promise.resolve();
    });
    await act(async () => {
      inlineInput!.closest("form")!.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
    expect(comments.length).toBe(1);
    expect(comments[0]?.comment).toBe("Clarify first sentence");

    // Header actions: prev/next doc, accept all, reject all, undo, switch to code diff, apply, close
    await act(async () => {
      domEnv!.container
        .querySelector<HTMLButtonElement>(`button[aria-label="${enUS.reviewCenter.prevDocument}"]`)
        ?.click();
      domEnv!.container
        .querySelector<HTMLButtonElement>(`button[aria-label="${enUS.reviewCenter.nextDocument}"]`)
        ?.click();
      findButtonByText(domEnv!.container, enUS.reader.acceptAll)?.click();
      await Promise.resolve();
    });
    expect(cards().every((el) => el.dataset.hunkDecision === "accepted")).toBe(true);

    await act(async () => {
      findButtonByText(domEnv!.container, enUS.reader.rejectAll)?.click();
      await Promise.resolve();
    });
    expect(cards().every((el) => el.dataset.hunkDecision === "rejected")).toBe(true);

    await act(async () => {
      findButtonByText(domEnv!.container, enUS.reviewCenter.undoHunkAction)?.click();
      await Promise.resolve();
    });
    expect(cards().every((el) => el.dataset.hunkDecision === "accepted")).toBe(true);

    await act(async () => {
      findButtonByText(domEnv!.container, enUS.reader.applyResolved)?.click();
      findButtonByText(domEnv!.container, enUS.reader.codeDiffView)?.click();
      domEnv!.container
        .querySelector<HTMLButtonElement>(`button[aria-label="${enUS.diff.closeComparison}"]`)
        ?.click();
      await Promise.resolve();
    });

    expect(applied.length).toBe(1);
    expect(applied[0]).toContain("First paragraph revised.");
    expect(prevDocs).toBe(1);
    expect(nextDocs).toBe(1);
    expect(switchedCode).toBe(1);
    expect(closed).toBe(1);

    // Bracket navigation + empty diff branch
    await act(async () => {
      viewRoot.render(
        <InkadeI18nProvider locale="en-US">
          <div>
            <InlineTrackChangesViewer
              navigationKeys="brackets"
              newMarkdown="Same\n"
              oldMarkdown="Same\n"
            />
            <ReviewHeaderBar
              applying={false}
              hasApplyHandler={false}
              hasHistory={false}
              hunksCount={0}
              onAcceptAll={() => {}}
              onApply={() => {}}
              onRejectAll={() => {}}
              onUndo={() => {}}
              pendingCount={0}
            />
            <ReviewKeyboardLegend navigationKeys="brackets" />
          </div>
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(domEnv!.container.textContent).toContain(enUS.diff.noChangesDesc);
    expect(domEnv!.container.textContent).toContain("[");
    expect(domEnv!.container.textContent).toContain("]");
  });

  it("enables @agent mention picker and ADE placeholder inside SuggestionHunkCard when active bindings exist", async () => {
    const viewRoot = createRoot(domEnv!.container);
    root = viewRoot;
    const binding: AdeThreadBinding = {
      id: asThreadBindingId("bnd_hunk_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: asSpaceId("spc_default"),
      target: { entityType: "document", entityId: asDocumentId("doc_1") },
      targetTitle: "Doc 1",
      anchor: null,
      adeKind: "codex",
      externalWorkspaceId: null,
      externalThreadId: "thr_hunk_1",
      deepLink: null,
      title: "Codex Rework",
      status: "running",
      lastSummary: null,
      unreadResult: false,
      lastSyncedAt: "2026-12-01T00:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
      activities: [],
      lastAckAt: null,
      cancelRequestedAt: null,
      leaseExpiresAt: null,
      releasedAt: null,
      createdByTokenId: null,
      tokenScopeSummary: null,
      runningSince: null,
      parentBindingId: null,
      progressSteps: [],
      pendingApproval: null,
      steeringQueue: [],
    };
    const submitted: string[] = [];

    await act(async () => {
      viewRoot.render(
        <InkadeI18nProvider locale="en-US">
          <InlineTrackChangesViewer
            bindings={[binding]}
            bridgeSessions={[
              {
                id: asBridgeSessionId("brs_hunk_1"),
                workspaceId: asWorkspaceId("ws_default"),
                harnessName: "codex",
                adeKind: "codex",
                externalThreadId: binding.externalThreadId,
                workspacePath: null,
                pid: null,
                capabilities: {},
                status: "online",
                lastSeenAt: "2026-12-01T00:00:00.000Z",
                createdAt: "2026-12-01T00:00:00.000Z",
              },
            ]}
            newMarkdown="New line\n"
            oldMarkdown="Old line\n"
            onCommentRework={(_hunk, comment) => submitted.push(comment)}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const card0 = domEnv!.container.querySelector<HTMLDivElement>("[data-hunk-id]")!;
    await act(async () => {
      findButtonByText(card0, enUS.reader.commentRework)?.click();
      await Promise.resolve();
    });

    const reworkInput = card0.querySelector<HTMLInputElement>(
      `input[placeholder="${enUS.reader.reworkPlaceholder}"]`,
    );
    expect(reworkInput).not.toBeNull();

    await act(async () => {
      setNativeInputValue(reworkInput!, "Revise @codex");
      await Promise.resolve();
    });
    const option = card0.querySelector<HTMLButtonElement>(
      `[data-testid="marginalia-agent-mention-option-${binding.id}"]`,
    );
    expect(option).not.toBeNull();
    await act(async () => {
      option?.click();
      await Promise.resolve();
    });
    await act(async () => {
      card0.querySelector("form")?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
    expect(submitted[0]).toContain(`@[Codex Rework](binding:${binding.id})`);
  });
});
