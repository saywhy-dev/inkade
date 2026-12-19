import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asSpaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
} from "@inkade/core";
import {
  createInkadeClient,
  InkadeApiError,
  InkadeHttpTransport,
  isInkadeApiError,
  type FetchLike,
} from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { WebSyncProvider } from "../features/sync/WebSyncProvider.tsx";
import { createRoot } from "../test-utils/bootstrap-dom.ts";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../test-utils/dom-harness.ts";
import {
  getProtocolMismatchFlagKey,
  PROTOCOL_MISMATCH_FLAG_PREFIX,
  readProtocolMismatchFlag,
  writeProtocolMismatchFlag,
} from "./protocol-mismatch-storage.ts";
import { clearUserScopedLocalStorage } from "./user-scoped-storage.ts";

describe("protocol-mismatch-storage cross-tab D5 flag", () => {
  let harness: WebDomHarness | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    window.localStorage.clear();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
        await Promise.resolve();
      });
      root = null;
    }
    window.localStorage.clear();
    harness?.cleanup();
    harness = null;
  });

  it("isolates D5 blocked flags per normalized server origin and clears on unblock", () => {
    const serverA = "https://notes-a.example.com/";
    const serverANormalized = "https://notes-a.example.com";
    const serverB = "https://notes-b.example.com";

    expect(getProtocolMismatchFlagKey(serverA)).toBe(
      `${PROTOCOL_MISMATCH_FLAG_PREFIX}${serverANormalized}`,
    );
    expect(readProtocolMismatchFlag(serverA)).toBe(false);

    writeProtocolMismatchFlag(serverA, { blocked: true, reason: "legacy_outbox_mutations" });
    expect(readProtocolMismatchFlag(serverANormalized)).toBe(true);
    expect(readProtocolMismatchFlag(serverB)).toBe(false);

    writeProtocolMismatchFlag(serverANormalized, { blocked: false, reason: null });
    expect(readProtocolMismatchFlag(serverA)).toBe(false);
    expect(window.localStorage.getItem(getProtocolMismatchFlagKey(serverA))).toBeNull();
  });

  it("guards a standalone InkadeClient and transport while keeping auth, sync, and read-only POST exempt", async () => {
    const serverUrl = "https://capture.example.com";
    const fetched: string[] = [];
    const fetchFn: FetchLike = (input) => {
      fetched.push(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    };
    const guard = () => {
      if (readProtocolMismatchFlag(serverUrl)) {
        throw new InkadeApiError(409, "PROTOCOL_MISMATCH_BLOCKED", "Blocked by cross-tab D5 flag");
      }
    };
    const client = createInkadeClient({ baseUrl: serverUrl, fetch: fetchFn });
    client.setMutationGuard(guard);
    const transport = new InkadeHttpTransport({ baseUrl: serverUrl, fetch: fetchFn });
    transport.setMutationGuard(guard);

    writeProtocolMismatchFlag(serverUrl, { blocked: true, reason: "protocol_version_mismatch" });
    const blockedErr = await client.documents
      .create({ spaceId: asSpaceId("spc_1"), kind: "article", title: "Blocked", contentMarkdown: "x" })
      .catch((e: unknown) => e);
    expect(isInkadeApiError(blockedErr)).toBe(true);
    expect((blockedErr as InkadeApiError).status).toBe(409);
    expect((blockedErr as InkadeApiError).code).toBe("PROTOCOL_MISMATCH_BLOCKED");
    expect(fetched).toHaveLength(0);

    await transport.requestJson("/api/v1/views/query", { method: "POST", body: "{}" });
    await transport.requestJson("/api/auth/sign-out", { method: "POST", body: "{}" });
    await transport.requestJson("/api/v1/sync/push", { method: "POST", body: "{}" });
    expect(fetched).toHaveLength(3);

    writeProtocolMismatchFlag(serverUrl, { blocked: false, reason: null });
    await transport.requestJson("/api/v1/documents", { method: "POST", body: "{}" });
    expect(fetched).toHaveLength(4);
  });

  it("clears a stale D5 flag after healthy WebSyncProvider startup and on clearUserScopedLocalStorage", async () => {
    const serverUrl = "https://stale-d5.example.com";
    writeProtocolMismatchFlag(serverUrl, { blocked: true, reason: "protocol_version_mismatch" });
    expect(readProtocolMismatchFlag(serverUrl)).toBe(true);

    const fetchFn: FetchLike = (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/sync/pull")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
              workspaceSchemaVersion: 1,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              serverInstanceId: "srv_healthy",
              syncEpoch: "ep_1",
              serverCurrentSeq: 1,
              scopeHash: "scope_1",
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: 1,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    };

    const client = createInkadeClient({ baseUrl: serverUrl, token: "tok_healthy", fetch: fetchFn });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    root = createRoot(harness!.container);
    await act(async () => {
      root!.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(InkadeSdkProvider, {
            client,
            queryClient,
            children: createElement(WebSyncProvider, {
              client,
              queryClient,
              children: createElement("div"),
            }),
          }),
        ),
      );
      await Promise.resolve();
    });

    await waitForCondition(() => !readProtocolMismatchFlag(serverUrl), {
      label: "stale D5 flag cleared after healthy startup",
    });
    expect(window.localStorage.getItem(getProtocolMismatchFlagKey(serverUrl))).toBeNull();

    writeProtocolMismatchFlag(serverUrl, { blocked: true, reason: "legacy_outbox_mutations" });
    expect(readProtocolMismatchFlag(serverUrl)).toBe(true);
    clearUserScopedLocalStorage();
    expect(readProtocolMismatchFlag(serverUrl)).toBe(false);
    expect(window.localStorage.getItem(getProtocolMismatchFlagKey(serverUrl))).toBeNull();
  });
});
