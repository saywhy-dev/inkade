import { describe, expect, test } from "bun:test";
import { asOutlineNodeId } from "./ids.ts";
import {
  MOBILE_EDITOR_COMMANDS,
  MOBILE_SELECTION_INTENTS,
  parseMobileCanvasMessage,
  parseMobileHostMessage,
  parseMobileShellWebMessage,
  type MobileCanvasToHostMessage,
  type MobileHostToCanvasMessage,
  type MobileShellWebToHostMessage,
} from "./mobile-bridge.ts";

describe("packages/core mobile-bridge", () => {
  test("parses valid host-to-canvas init, theme v2 (uiSkinId + fontScale), and outlineNodes", () => {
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
        uiSkinId: "linear",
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
      highlights: [
        {
          id: "hl_1",
          quote: "Hello",
          color: "amber",
          noteMarkdown: "Important",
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
    expect(
      parseMobileHostMessage({
        kind: "theme_change",
        theme: { ...initMsg.theme, uiSkinId: "unknown-skin" },
      }),
    ).toBeNull();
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
      { kind: "open_marginalia_sheet", documentId: "doc_1", highlightId: "hl_1" },
      { kind: "request_ai_quickview", documentId: "doc_1" },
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
      { kind: "outline_mutated", documentId: "doc_1" },
      { kind: "find_matches", current: 0, total: 0 },
      { kind: "find_matches", current: 2, total: 5 },
      { kind: "open_library_view" },
      { kind: "open_library_view", viewId: "view_1", spaceId: "spc_research", query: "status:done" },
    ];

    expect(MOBILE_SELECTION_INTENTS).toEqual(["highlight", "ask_agent"]);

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

  test("parses thin mobile-shell Web-to-Host messages and rejects invalid payloads", () => {
    const ready: MobileShellWebToHostMessage = { kind: "ready", path: "/daily" };
    const themeSync: MobileShellWebToHostMessage = {
      kind: "theme_sync",
      isDark: false,
      backgroundColor: "#ffffff",
      surface: "light",
      accent: "mono",
    };
    const capture: MobileShellWebToHostMessage = {
      kind: "open_native_capture",
      target: "clip",
      url: "https://inkade.app",
      title: "Spec",
    };
    const haptic: MobileShellWebToHostMessage = { kind: "haptic", style: "success" };

    expect(parseMobileShellWebMessage(JSON.stringify(ready))).toEqual(ready);
    expect(
      parseMobileShellWebMessage({ kind: "server_unreachable", message: "Failed to fetch" }),
    ).toEqual({
      kind: "server_unreachable",
      message: "Failed to fetch",
    });
    expect(parseMobileShellWebMessage(themeSync)).toEqual(themeSync);
    expect(parseMobileShellWebMessage(capture)).toEqual(capture);
    expect(parseMobileShellWebMessage({ kind: "open_shell_settings" })).toEqual({
      kind: "open_shell_settings",
    });
    expect(parseMobileShellWebMessage({ kind: "sign_out" })).toEqual({ kind: "sign_out" });
    expect(parseMobileShellWebMessage(haptic)).toEqual(haptic);

    expect(parseMobileShellWebMessage({ kind: "theme_sync", isDark: true })).toBeNull();
    expect(parseMobileShellWebMessage({ kind: "haptic", style: "invalid" })).toBeNull();
    expect(parseMobileShellWebMessage({ kind: "open_external_url", url: "not-a-url" })).toBeNull();
    expect(parseMobileShellWebMessage({ kind: "open_external_url", url: "javascript:alert(1)" })).toBeNull();
    expect(parseMobileShellWebMessage({ kind: "open_external_url", url: "ftp:bad" })).toBeNull();
  });
});
