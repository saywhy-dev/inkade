import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import { enUS, initInkadeI18n, zhCN } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { DailyHeaderBar } from "./DailyHeaderBar.tsx";
import { DailyOutlineView } from "./DailyOutlineView.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

describe("Web Daily lightweight voice capture trigger & on-demand VoiceCaptureBar", () => {
  let harness: WebDomHarness | null = null;

  beforeAll(() => {
    initInkadeI18n("en-US");
  });

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("keeps DailyHeaderBar action slots <= 5, hides voice toggle in read-only mode, and exposes localized trigger", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({ id: asDocumentId("doc_daily_hdr"), kind: "outline", dailyDate: "2026-12-11" });
    let voiceOpen = false;
    const makeState = (isReadOnly: boolean) =>
      ({
        t: (key: string) => key,
        locale: "en-US",
        activeDate: "2026-12-11",
        todayStr: "2026-12-11",
        relBadge: "",
        isToday: true,
        isReadOnly,
        dailyDoc: doc,
        activeNodes: [],
        viewMode: "outline",
        setViewMode: () => undefined,
        goDate: () => undefined,
        datePickerOpen: false,
        setDatePickerOpen: () => undefined,
        dateDraft: "2026-12-11",
        setDateDraft: () => undefined,
        summaryQuery: { data: undefined },
        reviewedAt: null,
        toggleReviewedMutation: { mutate: () => undefined, isPending: false },
        focusRailOpen: false,
        setFocusRailOpen: () => undefined,
        voiceOpen,
        setVoiceOpen: (updater: boolean | ((prev: boolean) => boolean)) => {
          voiceOpen = typeof updater === "function" ? updater(voiceOpen) : updater;
        },
      }) as unknown as DailyWorkspaceState;

    const editableHandle = await renderWithApp(<DailyHeaderBar state={makeState(false)} />, {
      container: harness.container,
      client: createTestInkadeClient(),
    });
    try {
      const header = harness.container.querySelector('[data-testid="daily-header"]');
      expect(header).not.toBeNull();
      const actionGroupsContainer = header?.querySelector("div.flex.items-center");
      // Action groups: [DateStepper, SegmentedControl, VoiceToggle, DailyHeaderMenu] -> 4 <= 5 slots
      const actionRoot = header?.querySelector('[data-testid="daily-voice-toggle"]')?.parentElement;
      expect(actionRoot).not.toBeNull();
      expect(actionRoot?.children.length ?? 0).toBeLessThanOrEqual(5);
      expect(actionGroupsContainer).not.toBeNull();

      const voiceBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="daily-voice-toggle"]',
      );
      expect(voiceBtn).not.toBeNull();
      expect(voiceBtn?.getAttribute("aria-expanded")).toBe("false");
      expect(voiceBtn?.getAttribute("aria-label")).toBe("voice.quickCaptureVoiceBtn");
      act(() => {
        voiceBtn!.click();
      });
      expect(voiceOpen).toBe(true);
    } finally {
      await editableHandle.unmount();
    }

    const readOnlyHandle = await renderWithApp(<DailyHeaderBar state={makeState(true)} />, {
      container: harness.container,
      client: createTestInkadeClient(),
    });
    try {
      expect(harness.container.querySelector('[data-testid="daily-voice-toggle"]')).toBeNull();
    } finally {
      await readOnlyHandle.unmount();
    }
  });

  it("mounts VoiceCaptureBar on-demand without disturbing the writing canvas, passes dailyDate, and invalidates dailyOutline", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    Object.defineProperty(globalThis.window, "scrollTo", { configurable: true, writable: true, value: () => {} });

    const targetDate = "2026-12-11";
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_voice"),
      kind: "outline",
      dailyDate: targetDate,
    });
    const seedNode = makeTestNode({
      id: asOutlineNodeId("nod_daily_seed"),
      documentId: dailyDoc.id,
      contentMarkdown: "Morning priorities",
      contentText: "Morning priorities",
    });

    const audioCalls: Array<{
      readonly target?: unknown;
      readonly dailyDate?: unknown;
      readonly mode?: unknown;
    }> = [];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = url.includes("/api/v1/documents/daily/")
        ? { document: dailyDoc, nodes: [seedNode], created: false }
        : url.includes("/api/v1/workspaces/summary")
          ? { docCount: 1, taskCount: 0, inboxCount: 0 }
          : url.includes("/api/v1/tasks")
            ? { tasks: [], total: 0, hasMore: false }
            : [];
      return Promise.resolve(
        new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
      );
    });
    Object.defineProperty(client.ingestAudio, "transcribe", {
      configurable: true,
      value: (input: {
        readonly target?: unknown;
        readonly dailyDate?: unknown;
        readonly mode?: unknown;
      }) => {
        audioCalls.push({
          target: input.target,
          dailyDate: input.dailyDate,
          mode: input.mode,
        });
        return Promise.resolve({
          text: "Voice note on daily",
          language: "en",
          durationSec: 2,
          attachmentId: "att_daily_voice_1",
          assetId: "ast_daily_voice_1",
          mode: "raw_only",
          document: dailyDoc,
          node: seedNode,
        });
      },
    });

    const queryClient = createTestQueryClient();
    const invalidatedDailyKeys: string[] = [];
    const origInvalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (filters) => {
      if (filters?.queryKey) {
        invalidatedDailyKeys.push(JSON.stringify(filters.queryKey));
      }
      return origInvalidate(filters);
    };

    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const dailyRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <DailyOutlineView date={targetDate} embedded />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([dailyRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      for (
        let i = 0;
        i < 25 && !harness.container.querySelector("[data-outline-view-mode]");
        i += 1
      ) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 2));
        });
      }

      const editorElBefore = harness.container.querySelector("[data-outline-view-mode]");
      expect(editorElBefore).not.toBeNull();
      // Collapsed by default: zero audio chrome interrupting writing flow
      expect(harness.container.querySelector('[data-testid="voice-capture-bar"]')).toBeNull();

      const voiceToggle = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="daily-voice-toggle"]',
      );
      expect(voiceToggle).not.toBeNull();
      expect(voiceToggle?.getAttribute("aria-label")).toBe(enUS.voice.quickCaptureVoiceBtn);
      expect(voiceToggle?.getAttribute("aria-expanded")).toBe("false");

      // Expand on demand
      await act(async () => {
        voiceToggle!.click();
        await Promise.resolve();
      });

      const voiceBar = harness.container.querySelector('[data-testid="voice-capture-bar"]');
      expect(voiceBar).not.toBeNull();
      expect(voiceToggle?.getAttribute("aria-expanded")).toBe("true");
      // Writing editor instance stays mounted without disruption
      expect(harness.container.querySelector("[data-outline-view-mode]")).toBe(editorElBefore);

      // Submit fallback audio upload and verify daily target + date + query invalidation
      const fileInput = voiceBar?.querySelector<HTMLInputElement>('input[type="file"]');
      expect(fileInput).not.toBeNull();
      Object.defineProperty(fileInput!, "files", {
        configurable: true,
        value: [new File(["audio"], "daily.webm", { type: "audio/webm" })],
      });
      await act(async () => {
        fileInput!.dispatchEvent(new Event("change", { bubbles: true }));
        await Promise.resolve();
      });

      expect(audioCalls).toEqual([
        { target: "daily", dailyDate: targetDate, mode: "raw_only" },
      ]);
      const expectedKey = JSON.stringify(inkadeQueryKeys.dailyOutline(targetDate));
      expect(invalidatedDailyKeys).toContain(expectedKey);

      // Close VoiceCaptureBar via close button
      const closeBtn = voiceBar?.querySelector<HTMLButtonElement>(
        `button[aria-label="${enUS.common.close}"]`,
      );
      expect(closeBtn).not.toBeNull();
      await act(async () => {
        closeBtn!.click();
        await Promise.resolve();
      });
      expect(harness.container.querySelector('[data-testid="voice-capture-bar"]')).toBeNull();
      expect(voiceToggle?.getAttribute("aria-expanded")).toBe("false");
      expect(zhCN.voice.quickCaptureVoiceBtn).toBe("语音记录");
    } finally {
      await handle.unmount();
      if (prevScrollToDescriptor) {
        Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>)["scrollTo"];
      }
    }
  });
});
