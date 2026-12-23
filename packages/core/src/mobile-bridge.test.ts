import { describe, expect, test } from "bun:test";
import { asOutlineNodeId } from "./ids.ts";
import {
  parseMobileCanvasMessage,
  parseMobileCanvasMessageEnvelope,
  parseMobileHostMessage,
} from "./mobile-bridge-runtime.ts";
import {
  MOBILE_BRIDGE_PROTOCOL_VERSION,
  MOBILE_BRIDGE_SESSION_TOKEN_FIELD,
  MOBILE_EDITOR_COMMANDS,
  MOBILE_SELECTION_INTENTS,
  type MobileCanvasToHostMessage,
  type MobileHostToCanvasMessage,
} from "./mobile-bridge.ts";

describe("packages/core mobile-bridge", () => {
  test("enforces Bridge v2 handshake, flush_ack parity, and a 5 MiB markdown ceiling", () => {
    const handshake: MobileHostToCanvasMessage = {
      kind: "hello",
      protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      sessionToken: "session_token_1234",
    };
    expect(parseMobileHostMessage(handshake)).toEqual(handshake);
    expect(parseMobileHostMessage({ kind: "hello", protocolVersion: 999 })).toBeNull();
    expect(parseMobileHostMessage({ kind: "hello" })).toBeNull();
    expect(parseMobileHostMessage({ kind: "hello", protocolVersion: "2" })).toBeNull();

    const ready: MobileCanvasToHostMessage = {
      kind: "ready",
      documentId: "doc_1",
      protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
    };
    expect(parseMobileCanvasMessage(ready)).toEqual(ready);
    expect(parseMobileCanvasMessage({ kind: "ready", documentId: "doc_1" })).toEqual({
      kind: "ready",
      documentId: "doc_1",
    });

    const ack: MobileCanvasToHostMessage = {
      kind: "flush_ack",
      requestId: "req_1",
      ok: true,
      protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
    };
    expect(parseMobileCanvasMessage(JSON.stringify(ack))).toEqual(ack);
    expect(
      parseMobileCanvasMessage({
        kind: "flush_ack",
        requestId: "req_2",
        ok: false,
        error: "flush failed",
      }),
    ).toEqual({ kind: "flush_ack", requestId: "req_2", ok: false, error: "flush failed" });
    expect(parseMobileCanvasMessage({ kind: "flush_ack", requestId: "req_3" })).toBeNull();
    expect(parseMobileCanvasMessage({ kind: "flush_ack", requestId: "req_3", ok: "true" })).toBeNull();
    const runtimeError: MobileCanvasToHostMessage = {
      kind: "runtime_error",
      documentId: "doc_1",
      error: "TypeError: canvas exploded",
      componentStack: "at Canvas",
      protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      sessionToken: "session_token_1234567890",
    };
    expect(parseMobileCanvasMessage(JSON.stringify(runtimeError))).toEqual(runtimeError);
    expect(
      parseMobileCanvasMessage({ kind: "runtime_error", documentId: "doc_1", error: "" }),
    ).toBeNull();
    expect(parseMobileCanvasMessage({ kind: "runtime_error", documentId: "", error: "boom" })).toBeNull();

    const underLimit = "a".repeat(1024 * 1024);
    expect(
      parseMobileCanvasMessage({
        kind: "save_markdown",
        documentId: "doc_1",
        markdown: underLimit,
        expectedVersion: 1,
      }),
    ).not.toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "save_markdown",
        documentId: "doc_1",
        markdown: "a".repeat(5 * 1024 * 1024 + 1),
        expectedVersion: 1,
      }),
    ).toBeNull();
  });

  test("parses valid host-to-canvas init, theme v2 (fontScale without uiSkinId), and outlineNodes", () => {
    const initMsg: MobileHostToCanvasMessage = {
      kind: "init",
      documentId: "doc_123",
      title: "Architecture",
      documentKind: "outline",
      markdown: "# Hello [[World]]",
      version: 4,
      sourceUrl: null,
      theme: {
        surface: "dark-dimmed",
        accent: "indigo",
        paperMode: "default",
        readerFont: "sans",
        fontSize: "base",
        typeset: "compact",
        motionProfile: "reduced-pulse",
        fontScale: 1.15,
      },
      mode: "read",
      bindings: [
        {
          id: "bnd_1",
          title: "Investigate RN bridge",
          adeKind: "paseo",
          status: "running",
          deepLink: null,
          lastSummary: "Inspecting specs",
        },
      ],
      comments: [
        {
          id: "cmt_1",
          anchorKind: "text_quote",
          quote: "Hello",
          color: "amber",
          bodyMarkdown: "Important",
          status: "open",
        },
      ],
      outlineNodes: [
        {
          id: "nod_1",
          documentId: "doc_123",
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "Root bullet",
          checked: false,
          collapsed: false,
        },
      ],
    };

    expect(parseMobileHostMessage(JSON.stringify(initMsg))).toEqual(initMsg);

    const docUpdate: MobileHostToCanvasMessage = {
      kind: "document_update",
      documentId: "doc_456",
      title: "Daily",
      documentKind: "outline",
      markdown: "",
      version: 2,
      outlineNodes: [
        {
          id: "nod_2",
          documentId: "doc_456",
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "Item",
          checked: null,
          collapsed: true,
        },
      ],
    };
    expect(parseMobileHostMessage(docUpdate)).toEqual(docUpdate);

    expect(parseMobileHostMessage({ kind: "init", version: -1 })).toBeNull();
    expect(
      parseMobileHostMessage({
        kind: "theme_change",
        theme: { ...initMsg.theme, fontScale: 2.5 },
      }),
    ).toBeNull();
    // Legacy uiSkinId field is ignored/stripped from canonical mobile theme payloads
    const withLegacySkin = parseMobileHostMessage({
      kind: "theme_change",
      theme: { ...initMsg.theme, uiSkinId: "linear" },
    });
    expect(withLegacySkin).toEqual({
      kind: "theme_change",
      theme: initMsg.theme,
    });
  });

  test("parses v2 host-to-canvas editor commands, trigger inserts, TOC scroll, and flush_now", () => {
    for (const command of MOBILE_EDITOR_COMMANDS) {
      const msg: MobileHostToCanvasMessage = { kind: "exec_command", command };
      expect(parseMobileHostMessage(msg)).toEqual(msg);
    }

    const withPayload: MobileHostToCanvasMessage = {
      kind: "exec_command",
      command: "zoomIn",
      payload: { nodeId: "nod_1" },
    };
    expect(parseMobileHostMessage(withPayload)).toEqual(withPayload);
    expect(parseMobileHostMessage({ kind: "exec_command", command: "not_a_cmd" })).toBeNull();

    const insertTrigger: MobileHostToCanvasMessage = {
      kind: "insert_at_trigger",
      text: "[[Architecture]] ",
      replaceFrom: 12,
      replaceTo: 18,
    };
    expect(parseMobileHostMessage(insertTrigger)).toEqual(insertTrigger);

    const scrollHeading: MobileHostToCanvasMessage = {
      kind: "scroll_to_heading",
      headingId: "architecture-overview",
    };
    expect(parseMobileHostMessage(scrollHeading)).toEqual(scrollHeading);
    expect(parseMobileHostMessage({ kind: "scroll_to_heading", headingId: "" })).toBeNull();

    const flush: MobileHostToCanvasMessage = { kind: "flush_now", requestId: "req_1" };
    expect(parseMobileHostMessage(flush)).toEqual(flush);
    expect(parseMobileHostMessage({ kind: "flush_now" })).toEqual({ kind: "flush_now" });

    // Bear 4x6 Aa format matrix commands with optional payloads
    expect(
      parseMobileHostMessage({
        kind: "exec_command",
        command: "toggle_highlight",
        payload: { color: "emerald" },
      }),
    ).toEqual({
      kind: "exec_command",
      command: "toggle_highlight",
      payload: { color: "emerald" },
    });
    expect(
      parseMobileHostMessage({
        kind: "exec_command",
        command: "insert_callout",
        payload: { kind: "tip" },
      }),
    ).toEqual({
      kind: "exec_command",
      command: "insert_callout",
      payload: { kind: "tip" },
    });
    expect(
      parseMobileHostMessage({
        kind: "exec_command",
        command: "edit_link",
        payload: { href: "https://inkade.dev" },
      }),
    ).toEqual({
      kind: "exec_command",
      command: "edit_link",
      payload: { href: "https://inkade.dev" },
    });
    for (const cmd of [
      "insert_date",
      "insert_table",
      "insert_callout",
      "toggle_highlight",
      "insert_divider",
      "backspace",
      "insert_newline",
      "edit_link",
    ] as const) {
      expect(MOBILE_EDITOR_COMMANDS).toContain(cmd);
    }

    // In-Note Find host-to-canvas messages
    const findQuery: MobileHostToCanvasMessage = { kind: "find_set_query", query: "Bridge" };
    const findEmptyQuery: MobileHostToCanvasMessage = { kind: "find_set_query", query: "" };
    const findNext: MobileHostToCanvasMessage = { kind: "find_step", direction: "next" };
    const findPrev: MobileHostToCanvasMessage = { kind: "find_step", direction: "prev" };
    const findClose: MobileHostToCanvasMessage = { kind: "find_close" };
    expect(parseMobileHostMessage(JSON.stringify(findQuery))).toEqual(findQuery);
    expect(parseMobileHostMessage(findEmptyQuery)).toEqual(findEmptyQuery);
    expect(parseMobileHostMessage(findNext)).toEqual(findNext);
    expect(parseMobileHostMessage(findPrev)).toEqual(findPrev);
    expect(parseMobileHostMessage(findClose)).toEqual(findClose);
    expect(parseMobileHostMessage({ kind: "find_step", direction: "first" })).toBeNull();
    expect(parseMobileHostMessage({ kind: "find_set_query", query: 42 })).toBeNull();

    // WebView IME suppression host-to-canvas messages (Aa Format Matrix vs Android Gboard)
    const suppressOn: MobileHostToCanvasMessage = { kind: "set_ime_suppressed", suppressed: true };
    const suppressOff: MobileHostToCanvasMessage = { kind: "set_ime_suppressed", suppressed: false };
    expect(parseMobileHostMessage(JSON.stringify(suppressOn))).toEqual(suppressOn);
    expect(parseMobileHostMessage(suppressOff)).toEqual(suppressOff);
    expect(parseMobileHostMessage({ kind: "set_ime_suppressed" })).toBeNull();
    expect(parseMobileHostMessage({ kind: "set_ime_suppressed", suppressed: "true" })).toBeNull();
  });

  test("parses valid canvas-to-host v1 & v2 messages and rejects malformed payloads", () => {
    const messages: MobileCanvasToHostMessage[] = [
      { kind: "navigate_wikilink", target: "Daily/2026-11-24" },
      { kind: "save_markdown", documentId: "doc_1", markdown: "# Updated", expectedVersion: 2 },
      {
        kind: "selection_state",
        state: {
          activeMarks: ["bold", "code"],
          activeBlock: "heading2",
          isOutline: true,
          canIndent: true,
          canOutdent: false,
          canMoveUp: true,
          canMoveDown: false,
          canUndo: true,
          canRedo: false,
          zoomBreadcrumb: [
            { id: "__root__", label: "Daily" },
            { id: "nod_1", label: "Sprint" },
          ],
          isDirty: true,
        },
      },
      {
        kind: "trigger_open",
        trigger: { kind: "wikilink", query: "Arch", from: 4, to: 10 },
      },
      { kind: "trigger_close" },
      {
        kind: "toc_updated",
        documentId: "doc_1",
        headings: [
          { id: "intro", level: 1, text: "Intro" },
          { id: "details", level: 2, text: "Details" },
        ],
      },
      { kind: "scroll_direction", direction: "down", scrollY: 142.5 },
      { kind: "dirty_state", documentId: "doc_1", dirty: true },
      { kind: "open_marginalia_sheet", documentId: "doc_1", commentId: "cmt_1" },
      { kind: "dispatch_selection", documentId: "doc_1", quote: "Key passage" },
      { kind: "dispatch_selection", documentId: "doc_1", quote: "Highlight me", intent: "highlight" },
      { kind: "dispatch_selection", documentId: "doc_1", quote: "Ask about this", intent: "ask_agent" },
      {
        kind: "outline_batch",
        documentId: "doc_1",
        operations: [
          {
            op: "create",
            tempId: "tmp_1",
            parentNodeId: null,
            orderKey: "a0",
            contentMarkdown: "New bullet",
            checked: false,
            collapsed: false,
          },
          {
            op: "update",
            nodeId: asOutlineNodeId("nod_existing_1"),
            contentMarkdown: "Edited bullet",
            checked: true,
          },
          {
            op: "move",
            nodeId: asOutlineNodeId("nod_existing_2"),
            parentNodeId: "nod_existing_1",
            orderKey: "a1",
          },
          {
            op: "delete",
            nodeId: asOutlineNodeId("nod_obsolete_3"),
          },
        ],
      },
      { kind: "find_matches", current: 0, total: 0 },
      { kind: "find_matches", current: 2, total: 5 },
      { kind: "open_library_view" },
      { kind: "open_library_view", viewId: "view_1", spaceId: "spc_research", query: "status:done" },
    ];

    expect(MOBILE_SELECTION_INTENTS.values).toEqual([
      "highlight",
      "annotate",
      "quote",
      "create_task",
      "ask_agent",
    ]);

    for (const msg of messages) {
      expect(parseMobileCanvasMessage(JSON.stringify(msg))).toEqual(msg);
    }

    expect(
      parseMobileCanvasMessage({
        kind: "dispatch_selection",
        documentId: "doc_1",
        quote: "Bad intent",
        intent: "copy",
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "outline_batch",
        documentId: "doc_1",
        operations: [{ op: "update", nodeId: "invalid_unprefixed", contentMarkdown: "Nope" }],
      }),
    ).toBeNull();

    expect(parseMobileCanvasMessage("{bad json")).toBeNull();
    expect(parseMobileCanvasMessage({ kind: "navigate_wikilink", target: "" })).toBeNull();
    expect(parseMobileCanvasMessage({ kind: "open_external_url", url: "not-a-url" })).toBeNull();
    expect(parseMobileCanvasMessage({ kind: "scroll_progress", progress: 1.5 })).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "toc_updated",
        documentId: "doc_1",
        headings: [{ id: "bad", level: 7, text: "Too deep" }],
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "scroll_direction",
        direction: "down",
        scrollY: -5,
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "trigger_open",
        trigger: { kind: "unknown", query: "", from: 0, to: 1 },
      }),
    ).toBeNull();
    expect(parseMobileCanvasMessage({ kind: "find_matches", current: -1, total: 2 })).toBeNull();
    expect(parseMobileCanvasMessage({ kind: "find_matches", current: 1.5, total: 2 })).toBeNull();
    expect(parseMobileCanvasMessage({ kind: "find_matches", current: 1, total: -3 })).toBeNull();
    expect(parseMobileCanvasMessage({ kind: "open_library_view", spaceId: 123 })).toBeNull();
  });

  test("parses all five selection intents and optional dispatch_selection anchor fields", () => {
    for (const intent of MOBILE_SELECTION_INTENTS.values) {
      const msg: MobileCanvasToHostMessage = {
        kind: "dispatch_selection",
        documentId: "doc_1",
        quote: "Selected passage",
        intent,
      };
      expect(parseMobileCanvasMessage(JSON.stringify(msg))).toEqual(msg);
    }

    const anchored: MobileCanvasToHostMessage = {
      kind: "dispatch_selection",
      documentId: "doc_1",
      quote: "Annotated passage",
      intent: "annotate",
      prefixContext: "before ",
      suffixContext: " after",
      color: "blue",
      bodyMarkdown: "**Important** note",
      rect: { top: 12.5, left: 4, width: 220, height: 18 },
    };
    expect(parseMobileCanvasMessage(JSON.stringify(anchored))).toEqual(anchored);

    const commentColored: MobileCanvasToHostMessage = {
      kind: "dispatch_selection",
      documentId: "doc_1",
      quote: "Sky passage",
      intent: "quote",
      color: "sky",
    };
    expect(parseMobileCanvasMessage(commentColored)).toEqual(commentColored);

    expect(
      parseMobileCanvasMessage({
        kind: "dispatch_selection",
        documentId: "doc_1",
        quote: "Bad color",
        color: "neon",
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "dispatch_selection",
        documentId: "doc_1",
        quote: "Oversized prefix",
        prefixContext: "p".repeat(1001),
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "dispatch_selection",
        documentId: "doc_1",
        quote: "Oversized body",
        bodyMarkdown: "b".repeat(20_001),
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "dispatch_selection",
        documentId: "doc_1",
        quote: "Malformed rect",
        rect: { top: 1, left: 2, width: 3 },
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "dispatch_selection",
        documentId: "doc_1",
        quote: "Negative rect",
        rect: { top: 1, left: 2, width: -3, height: 4 },
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "dispatch_selection",
        quote: "Missing documentId",
        intent: "highlight",
      }),
    ).toBeNull();
  });

  test("parses read_selection_change and request_edit_mode with finite rect and document bounds", () => {
    const activeSelection: MobileCanvasToHostMessage = {
      kind: "read_selection_change",
      documentId: "doc_1",
      active: true,
      quote: "Selected quote",
      prefixContext: "Leading context",
      suffixContext: "Trailing context",
      rect: { top: 40, left: 16, width: 240, height: 22 },
    };
    expect(parseMobileCanvasMessage(JSON.stringify(activeSelection))).toEqual(activeSelection);

    const clearedSelection: MobileCanvasToHostMessage = {
      kind: "read_selection_change",
      documentId: "doc_1",
      active: false,
    };
    expect(parseMobileCanvasMessage(clearedSelection)).toEqual(clearedSelection);

    const requestEdit: MobileCanvasToHostMessage = {
      kind: "request_edit_mode",
      documentId: "doc_1",
    };
    expect(parseMobileCanvasMessage(JSON.stringify(requestEdit))).toEqual(requestEdit);

    expect(
      parseMobileCanvasMessage({
        kind: "read_selection_change",
        active: true,
        quote: "Missing documentId",
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "read_selection_change",
        documentId: "doc_1",
        active: "true",
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "read_selection_change",
        documentId: "doc_1",
        active: true,
        rect: { top: 1, left: 2, height: 4 },
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "read_selection_change",
        documentId: "doc_1",
        active: true,
        rect: { top: Number.NaN, left: 2, width: 3, height: 4 },
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "read_selection_change",
        documentId: "doc_1",
        active: true,
        rect: { top: 1, left: Number.POSITIVE_INFINITY, width: 3, height: 4 },
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "read_selection_change",
        documentId: "doc_1",
        active: true,
        rect: { top: 1, left: 2, width: 3, height: Number.NEGATIVE_INFINITY },
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "read_selection_change",
        documentId: "doc_1",
        active: true,
        rect: { top: 1, left: 2, width: -3, height: 4 },
      }),
    ).toBeNull();
    expect(parseMobileCanvasMessage({ kind: "request_edit_mode" })).toBeNull();
    expect(parseMobileCanvasMessage({ kind: "request_edit_mode", documentId: "" })).toBeNull();
  });

  test("validates host-to-canvas set_keyboard_inset bounds and clear_selection", () => {
    for (const insetPx of [0, 0.5, 320, 1200]) {
      const msg: MobileHostToCanvasMessage = { kind: "set_keyboard_inset", insetPx };
      expect(parseMobileHostMessage(JSON.stringify(msg))).toEqual(msg);
    }

    const clearSelection: MobileHostToCanvasMessage = { kind: "clear_selection" };
    expect(parseMobileHostMessage(JSON.stringify(clearSelection))).toEqual(clearSelection);

    for (const insetPx of [
      -1,
      -0.01,
      1201,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(parseMobileHostMessage({ kind: "set_keyboard_inset", insetPx })).toBeNull();
    }
    expect(parseMobileHostMessage({ kind: "set_keyboard_inset" })).toBeNull();
    expect(parseMobileHostMessage({ kind: "set_keyboard_inset", insetPx: "320" })).toBeNull();
    expect(MOBILE_BRIDGE_PROTOCOL_VERSION).toBe(2);
  });

  test("validates Bridge v2 scroll-anchor set_mode, apply_rewrite, and PDF study messages", () => {
    const modeWithAnchor: MobileHostToCanvasMessage = {
      kind: "set_mode",
      mode: "edit",
      preserveScroll: true,
      scrollAnchor: {
        progress: 0.42,
        scrollY: 320,
        headingText: "Architecture",
        textSnippet: "Key invariant",
      },
    };
    expect(parseMobileHostMessage(JSON.stringify(modeWithAnchor))).toEqual(modeWithAnchor);
    expect(
      parseMobileHostMessage({
        kind: "set_mode",
        mode: "edit",
        scrollAnchor: { progress: 1.5 },
      }),
    ).toBeNull();
    expect(
      parseMobileHostMessage({
        kind: "set_mode",
        mode: "edit",
        scrollAnchor: { progress: 0.5, scrollY: -10 },
      }),
    ).toBeNull();

    const applyRewrite: MobileHostToCanvasMessage = {
      kind: "apply_rewrite",
      documentId: "doc_1",
      requestId: "rw_1",
      originalText: "draft sentence",
      rewrittenText: "refined sentence",
      expectedVersion: 4,
      prefixContext: "Intro ",
      suffixContext: " outro",
    };
    expect(parseMobileHostMessage(JSON.stringify(applyRewrite))).toEqual(applyRewrite);
    expect(
      parseMobileHostMessage({
        kind: "apply_rewrite",
        documentId: "doc_1",
        originalText: "",
        rewrittenText: "ok",
      }),
    ).toBeNull();
    expect(
      parseMobileHostMessage({
        kind: "apply_rewrite",
        documentId: "",
        originalText: "a",
        rewrittenText: "b",
      }),
    ).toBeNull();
    expect(
      parseMobileHostMessage({
        kind: "apply_rewrite",
        documentId: "doc_1",
        originalText: "a",
        rewrittenText: "b",
        expectedVersion: 0,
      }),
    ).toBeNull();
    expect(
      parseMobileHostMessage({
        kind: "apply_rewrite",
        documentId: "doc_1",
        originalText: "a",
        rewrittenText: "b",
        expectedVersion: "4",
      }),
    ).toBeNull();

    const setPdfView: MobileHostToCanvasMessage = {
      kind: "set_pdf_study_view",
      activeView: "pdf",
      page: 3,
    };
    expect(parseMobileHostMessage(JSON.stringify(setPdfView))).toEqual(setPdfView);
    expect(
      parseMobileHostMessage({ kind: "set_pdf_study_view", activeView: "invalid" }),
    ).toBeNull();
    expect(
      parseMobileHostMessage({ kind: "set_pdf_study_view", activeView: "pdf", page: 0 }),
    ).toBeNull();

    const anchorUpdated: MobileCanvasToHostMessage = {
      kind: "scroll_anchor_updated",
      documentId: "doc_1",
      mode: "edit",
      anchor: { progress: 0.42, scrollY: 320 },
    };
    expect(parseMobileCanvasMessage(JSON.stringify(anchorUpdated))).toEqual(anchorUpdated);

    const rewriteApplied: MobileCanvasToHostMessage = {
      kind: "rewrite_applied",
      documentId: "doc_1",
      requestId: "rw_1",
      applied: true,
      markdown: "# Title\n\nrefined sentence",
    };
    expect(parseMobileCanvasMessage(JSON.stringify(rewriteApplied))).toEqual(rewriteApplied);

    const pdfToggled: MobileCanvasToHostMessage = {
      kind: "pdf_study_toggled",
      activeView: "outline",
      page: 3,
    };
    expect(parseMobileCanvasMessage(JSON.stringify(pdfToggled))).toEqual(pdfToggled);
  });

  test("validates draft_snapshot and token-enveloped canvas messages", () => {
    const draftSnapshot: MobileCanvasToHostMessage = {
      kind: "draft_snapshot",
      documentId: "doc_1",
      markdown: "# Draft\n\nTyped word",
      expectedVersion: 4,
    };
    expect(parseMobileCanvasMessage(JSON.stringify(draftSnapshot))).toEqual(draftSnapshot);
    expect(
      parseMobileCanvasMessage({
        kind: "draft_snapshot",
        documentId: "",
        markdown: "x",
        expectedVersion: 1,
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "draft_snapshot",
        documentId: "doc_1",
        markdown: "x",
        expectedVersion: 0,
      }),
    ).toBeNull();

    const token = "tok_bridge_1234567890abcdef";
    const enveloped = parseMobileCanvasMessageEnvelope(
      JSON.stringify({
        [MOBILE_BRIDGE_SESSION_TOKEN_FIELD]: token,
        message: draftSnapshot,
      }),
    );
    expect(enveloped).toEqual({
      message: draftSnapshot,
      sessionToken: token,
    });
    expect(
      parseMobileCanvasMessageEnvelope(
        JSON.stringify({
          [MOBILE_BRIDGE_SESSION_TOKEN_FIELD]: "short",
          message: draftSnapshot,
        }),
      ),
    ).toBeNull();
  });

  test("validates rotate_session_token, session_token_rotated ack, and document_update mode/sourceUrl", () => {
    const updateMsg: MobileHostToCanvasMessage = {
      kind: "document_update",
      documentId: "doc_b",
      title: "Doc B",
      documentKind: "clip",
      markdown: "Body B",
      version: 3,
      sourceUrl: "https://inkade.dev/b",
      mode: "read",
    };
    expect(parseMobileHostMessage(updateMsg)).toEqual(updateMsg);

    const rotateMsg: MobileHostToCanvasMessage = {
      kind: "rotate_session_token",
      sessionToken: "rotated_session_token_9876543210",
      requestId: "rot_1",
    };
    expect(parseMobileHostMessage(rotateMsg)).toEqual(rotateMsg);
    expect(
      parseMobileHostMessage({ kind: "rotate_session_token", sessionToken: "short" }),
    ).toBeNull();

    const rotatedAck: MobileCanvasToHostMessage = {
      kind: "session_token_rotated",
      requestId: "rot_1",
      ok: true,
      protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
    };
    expect(parseMobileCanvasMessage(JSON.stringify(rotatedAck))).toEqual(rotatedAck);
  });

  test("validates payload-free bridge_auth_mismatch and rejects extra fields or token envelopes", () => {
    const mismatch: MobileCanvasToHostMessage = {
      kind: "bridge_auth_mismatch",
      protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      reason: "token_mismatch",
    };
    const missing: MobileCanvasToHostMessage = {
      kind: "bridge_auth_mismatch",
      protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      reason: "missing_session_token",
    };

    expect(parseMobileCanvasMessageEnvelope(JSON.stringify(mismatch))).toEqual({
      message: mismatch,
    });
    expect(parseMobileCanvasMessage(JSON.stringify(missing))).toEqual(missing);
    expect(
      parseMobileCanvasMessage({
        kind: "bridge_auth_mismatch",
        reason: "token_mismatch",
      }),
    ).toEqual({
      kind: "bridge_auth_mismatch",
      reason: "token_mismatch",
    });

    // Strict payload-free boundary: reject leaked token/payload fields, unknown reason, wrong version.
    expect(
      parseMobileCanvasMessage({
        kind: "bridge_auth_mismatch",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        reason: "token_mismatch",
        sessionToken: "leaked_token_1234567890",
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "bridge_auth_mismatch",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        reason: "token_mismatch",
        payload: { secret: "x" },
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "bridge_auth_mismatch",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        reason: "other_reason",
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessage({
        kind: "bridge_auth_mismatch",
        protocolVersion: 1,
        reason: "token_mismatch",
      }),
    ).toBeNull();
    expect(
      parseMobileCanvasMessageEnvelope(
        JSON.stringify({
          [MOBILE_BRIDGE_SESSION_TOKEN_FIELD]: "tok_bridge_1234567890abcdef",
          message: mismatch,
        }),
      ),
    ).toBeNull();
  });
});
