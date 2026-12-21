import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asBridgeSessionId,
  asDocumentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type BridgeSessionRecord,
  type CreateThreadBindingInput,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { QueryClient } from "@tanstack/react-query";
import type { DrawerCaptureSubmission } from "../../features/capture/quick-capture-core.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  dispatchCaptureContextToExternalAi,
  finalizeCaptureCommit,
} from "./quick-capture-commit-receipt.ts";

type Translate = ReturnType<typeof useInkadeTranslation>["t"];

const values: DrawerCaptureSubmission = {
  target: "space",
  spaceId: "spc_research",
  docKind: "article",
  title: "Captured note",
  text: "Body excerpt",
  sourceUrl: "",
  tagsText: "",
  captureAsTodo: false,
  markForAde: true,
};

function makeBridgeSession(overrides: Partial<BridgeSessionRecord> = {}): BridgeSessionRecord {
  return {
    id: asBridgeSessionId("bgs_capture_live"),
    workspaceId: asWorkspaceId("ws_default"),
    harnessName: "codex-bridge",
    adeKind: "codex",
    externalThreadId: "thr_capture_live_1",
    workspacePath: "/tmp/inkade-capture-bridge",
    pid: null,
    capabilities: {},
    status: "online",
    lastSeenAt: "2026-12-01T00:00:00.000Z",
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeBinding(): AdeThreadBinding {
  return {
    id: asThreadBindingId("bnd_capture_live_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId(values.spaceId),
    target: { entityType: "document", entityId: asDocumentId("doc_capture_live_1") },
    anchor: null,
    adeKind: "codex",
    externalWorkspaceId: "/tmp/inkade-capture-bridge",
    externalThreadId: "thr_capture_live_1",
    deepLink: null,
    title: "Captured note",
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
    targetTitle: null,
    createdByTokenId: null,
    tokenScopeSummary: null,
    runningSince: null,
    parentBindingId: null,
    progressSteps: [],
    pendingApproval: null,
    steeringQueue: [],
  };
}

function createSpyClient(): {
  readonly client: InkadeClient;
  readonly upserts: CreateThreadBindingInput[];
  readonly steers: Array<{ readonly bindingId: string; readonly text: string }>;
} {
  const upserts: CreateThreadBindingInput[] = [];
  const steers: Array<{ bindingId: string; text: string }> = [];
  const client = {
    threadBindings: {
      listBridgeSessions: () => Promise.resolve([]),
      upsert: (input: CreateThreadBindingInput) => {
        upserts.push(input);
        return Promise.resolve(makeBinding());
      },
      steer: (bindingId: string, input: { readonly text: string }) => {
        steers.push({ bindingId, text: input.text });
        return Promise.resolve(makeBinding());
      },
    },
  } as unknown as InkadeClient;
  return { client, upserts, steers };
}

describe("quick capture external AI handoff", () => {
  let harness: WebDomHarness | null = null;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  test("standalone capture copies structured context and never creates a pending binding", async () => {
    const { client, upserts, steers } = createSpyClient();
    const copied: string[] = [];
    const outcome = await dispatchCaptureContextToExternalAi({
      input: {
        docId: asDocumentId("doc_capture_live_1"),
        nodeId: null,
        title: "Captured note",
        excerpt: "Body excerpt",
      },
      client,
      embedHost: null,
      onlineBridgeSessions: [],
      copyText: (text) => {
        copied.push(text);
        return Promise.resolve(true);
      },
    });

    expect(outcome.route).toBe("copy");
    expect(outcome.copied).toBe(true);
    expect(upserts).toHaveLength(0);
    expect(steers).toHaveLength(0);
    expect(copied[0]).toContain("Track Changes");
    expect(copied[0]).toContain("Body excerpt");
    expect(copied[0]).not.toContain("thr_pending_");
  });

  test("finalizeCaptureCommit hands off through the online Bridge when one is live", async () => {
    const { client, upserts, steers } = createSpyClient();
    const queryClient = new QueryClient();
    const onClose = (): void => undefined;
    const t = ((key: string) => key) as Translate;

    await finalizeCaptureCommit({
      values,
      result: {
        docId: asDocumentId("doc_capture_live_1"),
        nodeId: null,
        title: "Captured note",
      },
      trimmed: "Body excerpt",
      isOffline: false,
      client,
      queryClient,
      onlineBridgeSessions: [makeBridgeSession()],
      onClose,
      t,
    });

    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({
      externalThreadId: "thr_capture_live_1",
      adeKind: "codex",
      status: "running",
    });
    expect(upserts[0]?.externalThreadId).not.toContain("thr_pending_");
    expect(steers).toHaveLength(1);
    expect(steers[0]?.text).toContain("Track Changes");
  });

  test("finalizeCaptureCommit copies context and calls onClose without any thread binding write", async () => {
    const { client, upserts } = createSpyClient();
    const queryClient = new QueryClient();
    const copied: string[] = [];
    let closed = false;
    const t = ((key: string) => key) as Translate;

    await finalizeCaptureCommit({
      values,
      result: {
        docId: asDocumentId("doc_capture_live_1"),
        nodeId: null,
        title: "Captured note",
      },
      trimmed: "Body excerpt",
      isOffline: false,
      client,
      queryClient,
      embedHost: null,
      onlineBridgeSessions: [],
      copyText: (text) => {
        copied.push(text);
        return Promise.resolve(true);
      },
      onClose: () => {
        closed = true;
      },
      t,
    });

    expect(closed).toBe(true);
    expect(upserts).toHaveLength(0);
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain("Track Changes");
    expect(copied[0]).not.toContain("thr_pending_");
  });
});
