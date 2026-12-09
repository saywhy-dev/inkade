import { describe, expect, test } from "bun:test";
import { MOBILE_BRIDGE_PROTOCOL_VERSION, type MobileHostToCanvasMessage } from "@inkade/core";
import {
  createCanvasHandshakeGate,
  planCanvasHandshake,
} from "./editor-canvas-handshake.ts";

const initMessage: Extract<MobileHostToCanvasMessage, { kind: "init" }> = {
  kind: "init",
  documentId: "doc_1",
  title: "Handshake Spec",
  documentKind: "article",
  markdown: "Body",
  version: 3,
  theme: {
    surface: "light",
    accent: "indigo",
    paperMode: "default",
    readerFont: "sans",
    fontSize: "base",
    fontScale: 1,
  },
  mode: "edit",
  bindings: [],
  highlights: [],
};

const helloMessage: MobileHostToCanvasMessage = {
  kind: "hello",
  protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
  sessionToken: "session_token_1234567890",
};

describe("Bridge v2 native handshake gate (DEF-01 native depth-in-depth)", () => {
  test("accepts exactly one handshake per document cycle and absorbs duplicate ready events", () => {
    const gate = createCanvasHandshakeGate();
    expect(gate.claim("doc_1")).toBe(true);
    expect(gate.claim("doc_1")).toBe(false);
    expect(gate.claim("doc_1")).toBe(false);
    expect(gate.claimedDocumentId()).toBe("doc_1");

    // A real navigation to another document is a new cycle.
    expect(gate.claim("doc_2")).toBe(true);
    expect(gate.claim("doc_1")).toBe(true);
  });

  test("reset lets a WebView reload re-inject hello + init", () => {
    const gate = createCanvasHandshakeGate();
    expect(gate.claim("doc_1")).toBe(true);
    expect(gate.claim("doc_1")).toBe(false);

    gate.reset();
    expect(gate.claimedDocumentId()).toBeNull();
    expect(gate.claim("doc_1")).toBe(true);
  });

  test("first ready injects ordered hello + init and drains the boot queue", () => {
    const gate = createCanvasHandshakeGate();
    const plan = planCanvasHandshake({
      gate,
      readyDocumentId: "doc_1",
      sessionToken: "session_token_1234567890",
      init: initMessage,
      queued: [{ kind: "set_mode", mode: "edit" }],
    });

    expect(plan.accept).toBe(true);
    expect(plan.messages).toEqual([helloMessage, initMessage]);
    expect(plan.drained).toEqual([{ kind: "set_mode", mode: "edit" }]);
  });

  test("a duplicate ready never re-injects init, hello, or queued messages", () => {
    const gate = createCanvasHandshakeGate();
    const first = planCanvasHandshake({
      gate,
      readyDocumentId: "doc_1",
      sessionToken: "session_token_1234567890",
      init: initMessage,
      queued: [],
    });
    expect(first.accept).toBe(true);

    const duplicate = planCanvasHandshake({
      gate,
      readyDocumentId: "doc_1",
      sessionToken: "session_token_1234567890",
      init: initMessage,
      queued: [{ kind: "set_mode", mode: "read" }],
    });
    expect(duplicate.accept).toBe(false);
    expect(duplicate.messages).toEqual([]);
    expect(duplicate.drained).toEqual([]);
  });

  test("a reload (gate reset) re-handshakes the same document after the absorbed duplicate", () => {
    const gate = createCanvasHandshakeGate();
    planCanvasHandshake({
      gate,
      readyDocumentId: "doc_1",
      sessionToken: "session_token_1234567890",
      init: initMessage,
      queued: [],
    });
    expect(
      planCanvasHandshake({
        gate,
        readyDocumentId: "doc_1",
        sessionToken: "session_token_1234567890",
        init: initMessage,
        queued: [],
      }).accept,
    ).toBe(false);

    gate.reset();
    const afterReload = planCanvasHandshake({
      gate,
      readyDocumentId: "doc_1",
      sessionToken: "session_token_1234567890",
      init: initMessage,
      queued: [],
    });
    expect(afterReload.accept).toBe(true);
    expect(afterReload.messages).toEqual([helloMessage, initMessage]);
  });
});
