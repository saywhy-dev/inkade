import { afterEach, describe, expect, test } from "bun:test";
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
import type { InkadeClient } from "@inkade/sdk";
import type {
  AgentComposerSubmitPayload,
  ComposerDocumentOption,
} from "../../agents/AgentComposerPanel.tsx";
import {
  dispatchOrOpenThreadDialog,
  registerEmbedHostBridge,
  type EmbedHostBridgeAdapter,
} from "../embed-host-bridge.ts";
import type { DispatchThreadTarget } from "../workspace-shell-store.ts";
import {
  buildDispatchAdeFullPrompt,
  executeDispatchAde,
} from "./dispatch-ade-helpers.ts";

const TARGET: DispatchThreadTarget = {
  target: { entityType: "document", entityId: asDocumentId("doc_dispatch_live") },
  spaceId: asSpaceId("spc_research"),
  title: "Dispatch Live Document",
  excerpt: "Offline-first sync notes.",
};

const DOCS = new Map<string, ComposerDocumentOption>();

function buildPayload(overrides: Partial<AgentComposerSubmitPayload> = {}): AgentComposerSubmitPayload {
  return {
    prompt: "Tighten the argument and flag unsupported claims.",
    mentionedDocIds: [],
    templateId: null,
    suggestionMode: true,
    adeKind: "codex",
    ...overrides,
  };
}

function makeBridgeSession(
  overrides: Partial<BridgeSessionRecord> = {},
): BridgeSessionRecord {
  return {
    id: asBridgeSessionId("bgs_live_codex"),
    workspaceId: asWorkspaceId("ws_default"),
    harnessName: "codex-bridge",
    adeKind: "codex",
    externalThreadId: "thr_live_codex_1",
    workspacePath: "/tmp/inkade-bridge",
    pid: null,
    capabilities: {},
    status: "online",
    lastSeenAt: "2026-12-01T00:00:00.000Z",
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeBinding(overrides: Partial<AdeThreadBinding> = {}): AdeThreadBinding {
  return {
    id: asThreadBindingId("bnd_bridge_live_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    target: TARGET.target,
    anchor: null,
    adeKind: "codex",
    externalWorkspaceId: "/tmp/inkade-bridge",
    externalThreadId: "thr_live_codex_1",
    deepLink: null,
    title: "Dispatch Live Document",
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
    ...overrides,
  };
}

function createSpyClient(): {
  readonly client: InkadeClient;
  readonly upserts: CreateThreadBindingInput[];
  readonly steers: Array<{
    readonly bindingId: string;
    readonly text: string;
    readonly mode: string;
  }>;
} {
  const upserts: CreateThreadBindingInput[] = [];
  const steers: Array<{ bindingId: string; text: string; mode: string }> = [];
  const client = {
    threadBindings: {
      upsert: (input: CreateThreadBindingInput) => {
        upserts.push(input);
        return Promise.resolve(makeBinding());
      },
      steer: (
        bindingId: string,
        input: { readonly text: string; readonly mode?: string | undefined },
      ) => {
        steers.push({ bindingId, text: input.text, mode: input.mode ?? "queued" });
        return Promise.resolve(makeBinding());
      },
    },
  } as unknown as InkadeClient;
  return { client, upserts, steers };
}

afterEach(() => {
  registerEmbedHostBridge(null);
});

describe("dispatch-ade honest prompt and routing", () => {
  test("suggestionMode writes track-changes guidance into the final prompt", () => {
    const withSuggestion = buildDispatchAdeFullPrompt({
      target: TARGET,
      payload: buildPayload({ suggestionMode: true }),
      docsById: DOCS,
    });
    expect(withSuggestion).toContain("Tighten the argument and flag unsupported claims.");
    expect(withSuggestion).toContain("Track Changes");
    expect(withSuggestion).toContain("do not directly overwrite or silently replace");

    const withoutSuggestion = buildDispatchAdeFullPrompt({
      target: TARGET,
      payload: buildPayload({ suggestionMode: false }),
      docsById: DOCS,
    });
    expect(withoutSuggestion).toContain("Tighten the argument and flag unsupported claims.");
    expect(withoutSuggestion).not.toContain("Track Changes");
  });

  test("standalone dispatch copies structured context and creates zero pending bindings", async () => {
    const { client, upserts, steers } = createSpyClient();
    const copied: string[] = [];
    const result = await executeDispatchAde(
      { target: TARGET, payload: buildPayload(), docsById: DOCS },
      {
        client,
        embedHost: null,
        onlineBridgeSessions: [],
        copyText: (text) => {
          copied.push(text);
          return Promise.resolve(true);
        },
      },
    );

    expect(result.route).toBe("copy");
    expect(result.copied).toBe(true);
    expect(upserts).toHaveLength(0);
    expect(steers).toHaveLength(0);
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain("Track Changes");
    expect(copied[0]).not.toContain("thr_pending_");
  });

  test("Embed host spawn keeps the live dispatch path and carries suggestion guidance", async () => {
    const { client, upserts } = createSpyClient();
    const spawns: Array<{ readonly prompt: string; readonly title: string }> = [];
    const copied: string[] = [];
    const result = await executeDispatchAde(
      { target: TARGET, payload: buildPayload(), docsById: DOCS },
      {
        client,
        embedHost: {
          canSpawnThread: true,
          requestSpawnThread: (input) => {
            spawns.push(input);
            return Promise.resolve(true);
          },
        },
        onlineBridgeSessions: [makeBridgeSession()],
        copyText: (text) => {
          copied.push(text);
          return Promise.resolve(true);
        },
      },
    );

    expect(result.route).toBe("embed");
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.prompt).toContain("Track Changes");
    expect(spawns[0]?.prompt).toContain("Offline-first sync notes.");
    expect(upserts).toHaveLength(0);
    expect(copied).toHaveLength(0);
  });

  test("online Bridge dispatch uses the real session thread id and wakes it with the prompt", async () => {
    const { client, upserts, steers } = createSpyClient();
    const copied: string[] = [];
    const result = await executeDispatchAde(
      { target: TARGET, payload: buildPayload(), docsById: DOCS },
      {
        client,
        embedHost: null,
        onlineBridgeSessions: [makeBridgeSession()],
        copyText: (text) => {
          copied.push(text);
          return Promise.resolve(true);
        },
      },
    );

    expect(result.route).toBe("bridge");
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({
      externalThreadId: "thr_live_codex_1",
      externalWorkspaceId: "/tmp/inkade-bridge",
      adeKind: "codex",
      status: "running",
    });
    expect(upserts[0]?.externalThreadId).not.toContain("thr_pending_");
    expect(steers).toHaveLength(1);
    expect(steers[0]?.bindingId).toBe("bnd_bridge_live_1");
    expect(steers[0]?.text).toContain("Track Changes");
    expect(steers[0]?.text).toContain("Offline-first sync notes.");
    expect(copied).toHaveLength(0);
  });

  test("dispatchOrOpenThreadDialog still spawns in Embed hosts with suggestion guidance", () => {
    const spawns: Array<{ readonly prompt: string; readonly title: string }> = [];
    const adapter: EmbedHostBridgeAdapter = {
      connected: true,
      hostId: "codex",
      canSpawnThread: true,
      canOpenThread: false,
      canCopyClipboard: false,
      canOpenExternalUrl: false,
      requestSpawnThread: (input) => {
        spawns.push({ prompt: input.prompt, title: input.title });
        return Promise.resolve(true);
      },
      requestOpenThread: () => Promise.resolve(undefined),
      requestCopy: () => Promise.resolve(false),
      requestOpenUrl: () => Promise.resolve(undefined),
    };
    registerEmbedHostBridge(adapter);
    let dialogOpened = false;
    dispatchOrOpenThreadDialog(
      TARGET,
      () => {
        dialogOpened = true;
      },
      { suggestionMode: true },
    );
    expect(dialogOpened).toBe(false);
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.prompt).toContain("Track Changes");
  });
});
