import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
} from "@inkade/core";
import {
  MOBILE_BRIDGE_PROTOCOL_VERSION,
  type MobileCanvasThemePayload,
  type MobileHostToCanvasMessage,
} from "@inkade/core/pure";
import { describe, expect, test } from "bun:test";
import {
  CanvasBridgeSessionController,
  type CanvasBridgeSessionDocContext,
  type CanvasInitState,
} from "./canvas-bridge-session-controller.ts";
import { buildUpdateSignature } from "./editor-canvas-handle.ts";
import type { MobileCanvasHostEventHandlers } from "./editor-canvas-url.ts";

const THEME: MobileCanvasThemePayload = {
  surface: "light",
  accent: "indigo",
  paperMode: "default",
  readerFont: "sans",
  fontSize: "base",
  typeset: "standard",
  motionProfile: "comfort",
  fontScale: 1,
};

function makeDoc(id: string, markdown: string, version = 1): DocumentRecord {
  return {
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_main"),
    spaceId: asSpaceId("spc_research"),
    kind: "article",
    visibility: "user",
    title: `Title ${id}`,
    slug: id,
    dailyDate: null,
    contentMarkdown: markdown,
    contentText: markdown,
    excerpt: markdown,
    tags: [],
    version,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-08T09:00:00.000Z",
    updatedAt: "2026-12-08T09:00:00.000Z",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    trashGeneration: null,
  };
}

interface FakeTimer {
  readonly id: number;
  readonly ms: number;
  readonly cb: () => void;
  cancelled: boolean;
}

function createHarness(options?: {
  readonly initialDoc?: DocumentRecord;
  readonly maxPendingMessages?: number;
  readonly activeForeground?: () => boolean;
  readonly handlers?: MobileCanvasHostEventHandlers;
  readonly onBeforeDocumentSwitch?: (from: string, to: string) => Promise<void> | void;
}) {
  let tokenSeq = 0;
  let timerSeq = 0;
  const timers = new Map<number, FakeTimer>();
  const injected: Array<{ readonly message: MobileHostToCanvasMessage; readonly token: string }> = [];
  const initStates: CanvasInitState[] = [];
  const loadErrors: string[] = [];
  const flushTimeouts: string[] = [];
  const prewarmed: string[] = [];
  const docReuses: Array<readonly [string, string]> = [];
  let resets = 0;
  let authMismatchRecoveries = 0;
  let docContext: CanvasBridgeSessionDocContext = {
    document: options?.initialDoc ?? makeDoc("doc_1", "Initial markdown", 1),
    mode: "edit",
    themePayload: THEME,
    activeOrigin: "inkade-app://localhost",
    isDirty: false,
  };
  let handlers: MobileCanvasHostEventHandlers = options?.handlers ?? {};

  const controller = new CanvasBridgeSessionController({
    initialDocument: docContext.document,
    createSessionToken: () => {
      tokenSeq += 1;
      return `tok_${String(tokenSeq).padStart(60, "0")}`;
    },
    injectMessage: (message, token) => {
      injected.push({ message, token });
    },
    getDocContext: () => docContext,
    getHandlers: () => handlers,
    isActiveForeground: options?.activeForeground,
    onInitStateChange: (state) => initStates.push(state),
    onCanvasReset: () => {
      resets += 1;
    },
    onLoadError: (msg) => loadErrors.push(msg),
    onFlushTimeout: (info) => flushTimeouts.push(info.reason ?? "none"),
    onBridgeAuthMismatchActive: () => {
      authMismatchRecoveries += 1;
    },
    onPrewarmed: (origin) => prewarmed.push(origin),
    onBeforeDocumentSwitch: options?.onBeforeDocumentSwitch,
    onRecordDocReuse: (from, to) => docReuses.push([from, to]),
    maxPendingMessages: options?.maxPendingMessages,
    schedule: (cb, ms) => {
      timerSeq += 1;
      const id = timerSeq;
      timers.set(id, { id, ms, cb, cancelled: false });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    cancel: (handle) => {
      const entry = timers.get(Number(handle));
      if (entry) entry.cancelled = true;
    },
  });

  const fireTimersByMs = (targetMs: number): void => {
    for (const timer of [...timers.values()]) {
      if (!timer.cancelled && timer.ms === targetMs) {
        timer.cancelled = true;
        timer.cb();
      }
    }
  };

  const sendReady = (docId: string): void => {
    controller.handleWebMessageData(
      JSON.stringify({
        kind: "ready",
        documentId: docId,
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      }),
    );
  };

  return {
    controller,
    injected,
    initStates,
    loadErrors,
    flushTimeouts,
    prewarmed,
    docReuses,
    timers,
    getResets: () => resets,
    getAuthMismatchRecoveries: () => authMismatchRecoveries,
    setDocContext: (next: Partial<CanvasBridgeSessionDocContext>) => {
      docContext = { ...docContext, ...next };
    },
    setHandlers: (next: MobileCanvasHostEventHandlers) => {
      handlers = next;
    },
    fireTimersByMs,
    sendReady,
  };
}

describe("CanvasBridgeSessionController", () => {
  test("queues messages before ready within cap, flushes after handshake, and absorbs duplicate ready", () => {
    const readyEvents: string[] = [];
    const harness = createHarness({
      maxPendingMessages: 3,
      handlers: { onReady: (docId) => readyEvents.push(docId) },
    });

    harness.controller.sendMessage({ kind: "find_set_query", query: "drop-me" });
    harness.controller.sendMessage({ kind: "find_set_query", query: "q1" });
    harness.controller.sendMessage({ kind: "find_set_query", query: "q2" });
    harness.controller.sendMessage({ kind: "set_mode", mode: "read", preserveScroll: true });

    expect(harness.injected).toHaveLength(0);
    expect(harness.controller.getState().pendingMessageCount).toBe(3);

    harness.sendReady("doc_1");
    expect(harness.controller.isReady()).toBe(true);
    expect(harness.controller.getState().pendingMessageCount).toBe(0);
    expect(harness.prewarmed).toEqual(["inkade-app://localhost"]);
    expect(readyEvents).toEqual(["doc_1"]);
    expect(harness.injected.map((entry) => entry.message.kind)).toEqual([
      "hello",
      "init",
      "find_set_query",
      "find_set_query",
      "set_mode",
    ]);
    const firstQuery = harness.injected[2]?.message;
    expect(firstQuery).toEqual({ kind: "find_set_query", query: "q1" });

    harness.sendReady("doc_1");
    expect(harness.injected).toHaveLength(5);
    expect(readyEvents).toEqual(["doc_1"]);
  });

  test("handles handshake watchdog timeout and clears on ready", () => {
    const harness = createHarness();
    harness.controller.armHandshakeWatchdog();
    harness.fireTimersByMs(10_000);
    expect(harness.controller.getState().initState).toBe("timeout");
    expect(harness.initStates).toEqual(["timeout"]);

    harness.controller.resetSession({ incrementReload: true });
    expect(harness.controller.getState().initState).toBe("loading");
    expect(harness.controller.getState().reloadAttempt).toBe(1);
    expect(harness.controller.getState().urlBridgeToken).not.toBe(
      `tok_${String(1).padStart(60, "0")}`,
    );

    harness.controller.armHandshakeWatchdog();
    harness.sendReady("doc_1");
    harness.fireTimersByMs(10_000);
    expect(harness.controller.getState().initState).toBe("ready");
  });

  test("flushes dirty outgoing doc, rotates session token, drains queued messages, and handles timeout/rejection", async () => {
    const switchCalls: Array<readonly [string, string]> = [];
    const cleared: string[] = [];
    const harness = createHarness({
      onBeforeDocumentSwitch: (from, to) => {
        switchCalls.push([from, to]);
      },
    });
    harness.sendReady("doc_1");
    const tokenBefore = harness.controller.getActiveToken();

    const doc2 = makeDoc("doc_2", "Second doc", 2);
    harness.setDocContext({ document: doc2, isDirty: false });
    harness.controller.handleDocumentSync({
      snapshot: {
        document: doc2,
        mode: "edit",
        themePayload: THEME,
        activeOrigin: "inkade-app://localhost",
        isDirty: false,
      },
      updateSig: buildUpdateSignature({ document: doc2 }),
      dirtyAtSwitch: true,
      outgoingSnapshot: { id: "snap_doc_1" },
      onClearOutgoingSnapshot: (docId) => cleared.push(docId),
    });

    const flushMsg = harness.injected.find((entry) => entry.message.kind === "flush_now");
    expect(flushMsg?.message.kind).toBe("flush_now");
    expect(harness.controller.getOutgoingFlushDocId()).toBe("doc_1");
    if (!flushMsg || flushMsg.message.kind !== "flush_now") return;

    harness.controller.handleWebMessageData(
      JSON.stringify({
        kind: "flush_ack",
        requestId: flushMsg.message.requestId,
        ok: true,
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      }),
    );

    await Promise.resolve();
    await Promise.resolve();

    expect(switchCalls).toEqual([["doc_1", "doc_2"]]);
    expect(cleared).toEqual(["doc_1"]);
    expect(harness.controller.getOutgoingFlushDocId()).toBeNull();
    expect(harness.docReuses).toEqual([["doc_1", "doc_2"]]);

    const rotateMsg = harness.injected.find(
      (entry) => entry.message.kind === "rotate_session_token",
    );
    expect(rotateMsg?.message.kind).toBe("rotate_session_token");
    if (!rotateMsg || rotateMsg.message.kind !== "rotate_session_token") return;
    const rotatedToken = rotateMsg.message.sessionToken;
    expect(rotatedToken).not.toBe(tokenBefore);

    // Messages sent while token rotation is in flight are queued and flushed with the new token.
    harness.controller.sendMessage({ kind: "find_set_query", query: "after-rotate" });
    expect(harness.controller.getState().hasPendingRotation).toBe(true);
    expect(harness.controller.getState().pendingMessageCount).toBe(1);

    harness.controller.handleWebMessageData(
      JSON.stringify({
        kind: "session_token_rotated",
        requestId: rotateMsg.message.requestId,
        ok: true,
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      }),
    );

    expect(harness.controller.getActiveToken()).toBe(rotatedToken);
    expect(harness.controller.getState().hasPendingRotation).toBe(false);
    expect(harness.controller.getState().pendingMessageCount).toBe(0);
    const postRotateTail = harness.injected.slice(-2);
    expect(postRotateTail[0]?.token).toBe(rotatedToken);
    expect(postRotateTail[0]?.message.kind).toBe("document_update");
    if (postRotateTail[0]?.message.kind === "document_update") {
      expect(postRotateTail[0].message.documentId).toBe("doc_2");
    }
    expect(postRotateTail[1]).toEqual({
      message: { kind: "find_set_query", query: "after-rotate" },
      token: rotatedToken,
    });

    // A rotation timeout on a subsequent switch triggers a bounded reload reset.
    const doc3 = makeDoc("doc_3", "Third doc", 1);
    harness.setDocContext({ document: doc3 });
    harness.controller.handleDocumentSync({
      snapshot: {
        document: doc3,
        mode: "edit",
        themePayload: THEME,
        activeOrigin: "inkade-app://localhost",
        isDirty: false,
      },
      updateSig: buildUpdateSignature({ document: doc3 }),
      dirtyAtSwitch: false,
    });
    await Promise.resolve();
    expect(harness.controller.getState().hasPendingRotation).toBe(true);
    harness.fireTimersByMs(1500);
    expect(harness.controller.getState().reloadAttempt).toBe(1);
    expect(harness.controller.getState().initState).toBe("loading");
    expect(harness.controller.isReady()).toBe(false);
  });

  test("ignores stale flush_ack, triggers timeout callback, and settles cleanly on destroy", async () => {
    const harness = createHarness();
    expect(await harness.controller.flushNow("before_ready")).toBe(false);

    harness.sendReady("doc_1");
    const timedOutFlush = harness.controller.flushNow("dirty_probe");
    harness.fireTimersByMs(250);
    expect(await timedOutFlush).toBe(false);
    expect(harness.flushTimeouts).toEqual(["dirty_probe"]);

    const pendingDestroyFlush = harness.controller.flushNow("unmount");
    harness.controller.destroy();
    expect(await pendingDestroyFlush).toBe(false);
    expect(harness.controller.getState().destroyed).toBe(true);
    expect(await harness.controller.flushNow("after_destroy")).toBe(false);
    const sentBefore = harness.injected.length;
    harness.controller.sendMessage({ kind: "clear_selection" });
    harness.controller.resetSession({ incrementReload: true });
    expect(harness.injected).toHaveLength(sentBefore);
  });

  test("routes load/http/runtime errors, auth mismatch foreground gating, and malformed payloads", () => {
    let active = false;
    const harness = createHarness({ activeForeground: () => active });

    harness.controller.handleHttpError(200, "ok");
    expect(harness.controller.getState().initState).toBe("loading");
    harness.controller.handleHttpError(502, "bad gateway");
    expect(harness.controller.getState().initState).toBe("error");
    expect(harness.loadErrors).toEqual(["bad gateway"]);

    harness.controller.handleLoadStart();
    expect(harness.controller.getState().initState).toBe("loading");
    expect(harness.getResets()).toBe(1);

    harness.sendReady("doc_1");
    harness.controller.handleWebMessageData("not-valid-json{{{");
    expect(harness.controller.isReady()).toBe(true);

    // Review #5 P1-1: subresource HTTP 4xx/5xx after canvasReady must NOT trigger onLoadError or unmount editor.
    harness.controller.handleHttpError(404, "missing subresource image");
    harness.controller.handleHttpError(500, "subresource server error");
    expect(harness.controller.isReady()).toBe(true);
    expect(harness.controller.getState().initState).toBe("ready");
    expect(harness.loadErrors).toEqual(["bad gateway"]);

    harness.controller.handleWebMessageData(
      JSON.stringify({
        kind: "bridge_auth_mismatch",
        reason: "missing_token",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      }),
    );
    expect(harness.getAuthMismatchRecoveries()).toBe(0);

    active = true;
    harness.controller.handleWebMessageData(
      JSON.stringify({
        kind: "bridge_auth_mismatch",
        reason: "token_mismatch",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      }),
    );
    expect(harness.getAuthMismatchRecoveries()).toBe(1);

    harness.controller.handleWebMessageData(
      JSON.stringify({
        kind: "runtime_error",
        documentId: "doc_1",
        error: "boom",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      }),
    );
    expect(harness.controller.isReady()).toBe(false);
    expect(harness.controller.getState().initState).toBe("error");
    expect(harness.loadErrors).toEqual(["bad gateway", "boom"]);
  });

  test("skips unchanged update signatures and dirty echoes while forwarding genuine updates", () => {
    const harness = createHarness();
    const doc1 = makeDoc("doc_1", "Initial markdown", 1);
    harness.sendReady("doc_1");
    const countAfterReady = harness.injected.length;

    const baseSig = buildUpdateSignature({ document: doc1 });
    harness.controller.handleDocumentSync({
      snapshot: {
        document: doc1,
        mode: "edit",
        themePayload: THEME,
        activeOrigin: "inkade-app://localhost",
        isDirty: false,
      },
      updateSig: baseSig,
      dirtyAtSwitch: false,
    });
    expect(harness.injected).toHaveLength(countAfterReady);

    const dirtyDoc = makeDoc("doc_1", "Initial markdown", 2);
    harness.controller.handleDocumentSync({
      snapshot: {
        document: dirtyDoc,
        mode: "edit",
        themePayload: THEME,
        activeOrigin: "inkade-app://localhost",
        isDirty: true,
      },
      updateSig: buildUpdateSignature({ document: dirtyDoc }),
      dirtyAtSwitch: false,
    });
    expect(harness.injected).toHaveLength(countAfterReady);

    const updatedDoc = makeDoc("doc_1", "Server updated markdown", 3);
    harness.controller.handleDocumentSync({
      snapshot: {
        document: updatedDoc,
        mode: "edit",
        themePayload: THEME,
        activeOrigin: "inkade-app://localhost",
        isDirty: false,
      },
      updateSig: buildUpdateSignature({ document: updatedDoc }),
      dirtyAtSwitch: false,
    });
    expect(harness.injected).toHaveLength(countAfterReady + 1);
    expect(harness.injected.at(-1)?.message).toMatchObject({
      kind: "document_update",
      documentId: "doc_1",
      markdown: "Server updated markdown",
      version: 3,
    });
    expect(harness.controller.getLastDraft()).toEqual({
      documentId: "doc_1",
      markdown: "Server updated markdown",
      version: 3,
    });
  });
});
