import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  asApprovalId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type AdeThreadStatus,
} from "@inkade/core";
import { initInkadeI18n, useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestNode,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { getAdeStatusLabel } from "../agents/ade-status-labels.ts";
import { useThreadBindingControlMutations } from "../agents/useThreadBindingControlMutations.ts";
import { buildVisibleScheduleGroups, indexSpacesById } from "./selectors.ts";

describe("ade-status-labels & daily selectors", () => {
  beforeAll(() => {
    initInkadeI18n("en-US");
  });

  it("maps short and full ADE status labels consistently across all 6 statuses", () => {
    const t = ((key: string) => key) as unknown as ReturnType<typeof useInkadeTranslation>["t"];
    const statuses: readonly AdeThreadStatus[] = [
      "waiting_input",
      "running",
      "queued",
      "failed",
      "completed",
      "archived",
    ];
    for (const status of statuses) {
      expect(getAdeStatusLabel(status, t, "short").length).toBeGreaterThan(0);
      expect(getAdeStatusLabel(status, t, "full").length).toBeGreaterThan(0);
    }
    expect(getAdeStatusLabel("waiting_input", t, "short")).toBe("common.statusWaitingShort");
    expect(getAdeStatusLabel("waiting_input", t, "full")).toBe("common.statusWaitingInput");
  });

  it("slices visible schedule groups to 10 tasks deterministically and indexes spaces", () => {
    const docId = asDocumentId("doc_sched");
    const makeEntry = (idx: number) => ({
      node: makeTestNode({ id: asOutlineNodeId(`n_${idx}`), documentId: docId }),
      isExternal: false,
      documentTitle: "Daily",
    });
    const groups = buildVisibleScheduleGroups(
      {
        morning: [1, 2, 3, 4].map(makeEntry),
        afternoon: [5, 6, 7, 8].map(makeEntry),
        evening: [9, 10, 11, 12].map(makeEntry),
        today: [13].map(makeEntry),
      },
      true,
      10,
    );
    expect(groups.map((g) => [g.slot, g.entries.length])).toEqual([
      ["morning", 4],
      ["afternoon", 4],
      ["evening", 2],
    ]);

    const fallbackGroups = buildVisibleScheduleGroups(
      {
        morning: [],
        afternoon: [],
        evening: [],
        today: [1, 2, 3].map(makeEntry),
      },
      false,
      2,
    );
    expect(fallbackGroups).toHaveLength(1);
    expect(fallbackGroups[0]?.entries).toHaveLength(2);

    const sp1 = makeTestSpace({ id: asSpaceId("spc_one"), name: "One" });
    const indexed = indexSpacesById([sp1]);
    expect(indexed.get(sp1.id)?.name).toBe("One");
  });
});

describe("useThreadBindingControlMutations", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("patches threadBindings caches via prefix and clears steering drafts on steer", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const bindingId = asThreadBindingId("bnd_ctrl_1");
    const initialBinding: AdeThreadBinding = makeTestBinding({
      id: bindingId,
      workspaceId: asWorkspaceId("ws_1"),
      documentId: asDocumentId("doc_1"),
      adeKind: "codex",
      externalThreadId: "thr_ctrl",
      title: "Control Test",
      status: "waiting_input",
      unreadResult: true,
      lastSyncedAt: "2026-12-04T09:00:00.000Z",
      createdAt: "2026-12-04T09:00:00.000Z",
      pendingApproval: {
        id: asApprovalId("apr_1"),
        action: "Apply migration",
        risk: "medium",
        expiresAt: null,
      },
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), [initialBinding]);

    const client = createTestInkadeClient();
    client.threadBindings.approve = () =>
      Promise.resolve({
        ...initialBinding,
        status: "running",
        pendingApproval: {
          ...initialBinding.pendingApproval!,
          decision: "approved",
          decidedAt: "2026-12-04T09:01:00.000Z",
        },
      });
    client.threadBindings.steer = () => Promise.resolve({ ...initialBinding, status: "running" });

    const drafts: Record<string, string> = { [bindingId]: "keep going" };
    let afterCount = 0;
    let controls!: ReturnType<typeof useThreadBindingControlMutations>;

    function Probe() {
      controls = useThreadBindingControlMutations({
        setSteeringDraftById: (updater) => {
          const next = typeof updater === "function" ? updater(drafts) : updater;
          Object.assign(drafts, next);
        },
        onAfterMutation: () => {
          afterCount += 1;
        },
      });
      return null;
    }

    const handle = await renderWithApp(<Probe />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await act(async () => {
        await controls.approveBindingMutation.mutateAsync({
          bindingId,
          approvalId: "apr_1",
          decision: "approved",
        });
      });

      const cachedAfterApprove = queryClient.getQueryData<readonly AdeThreadBinding[]>(
        inkadeQueryKeys.threadBindings({}),
      );
      expect(cachedAfterApprove?.[0]?.status).toBe("running");
      expect(cachedAfterApprove?.[0]?.pendingApproval?.decision).toBe("approved");

      await act(async () => {
        await controls.steerBindingMutation.mutateAsync({
          bindingId,
          text: "keep going",
          mode: "queued",
        });
      });
      expect(drafts[bindingId]).toBe("");
      expect(afterCount).toBe(2);
    } finally {
      await handle.unmount();
    }
  });
});
