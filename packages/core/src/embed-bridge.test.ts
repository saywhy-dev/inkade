import { describe, expect, test } from "bun:test";
import {
  embedCommandInputSchema,
  embedShellEventInputSchema,
  embedTicketExchangeInputSchema,
  embedTicketResponseSchema,
  INKADE_EMBED_PROTOCOL,
  inkadeRequestOpenUrlPayloadSchema,
  parseHostToInkadeMessage,
  parseInkadeToHostMessage,
} from "./embed-bridge.ts";

describe("embed-bridge postMessage protocol & URL boundary validation", () => {
  test("parseHostToInkadeMessage accepts all valid host message variants and rejects malformed payloads", () => {
    const hello = parseHostToInkadeMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.hello",
      payload: {
        hostId: "bb-desktop",
        hostName: "BB IDE",
        capabilities: ["spawn_thread", "open_external_url"],
        theme: "dark",
        projectContext: { repoName: "inkade" },
      },
    });
    expect(hello?.type).toBe("host.hello");
    if (hello?.type === "host.hello") {
      expect(hello.payload.capabilities).toEqual(["spawn_thread", "open_external_url"]);
    }

    const nav = parseHostToInkadeMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.navigate",
      payload: { path: "/docs/doc_1" },
    });
    expect(nav?.type).toBe("host.navigate");

    const gotoAnchor = parseHostToInkadeMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.goto_anchor",
      payload: { documentId: "doc_1", headingSlug: "architecture", commentId: "cmt_1" },
    });
    expect(gotoAnchor?.type).toBe("host.goto_anchor");

    const gotoTaskComment = parseHostToInkadeMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.goto_anchor",
      payload: { entityType: "task", entityId: "tsk_1", commentId: "cmt_2" },
    });
    expect(gotoTaskComment?.type).toBe("host.goto_anchor");

    expect(
      parseHostToInkadeMessage({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.goto_anchor",
        payload: { commentId: "cmt_missing_target" },
      }),
    ).toBeNull();

    const themeChanged = parseHostToInkadeMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.theme_changed",
      payload: { theme: "system" },
    });
    expect(themeChanged?.type).toBe("host.theme_changed");

    const contextChanged = parseHostToInkadeMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.context_changed",
      payload: { gitRemote: "git@github.com:acme/inkade.git" },
    });
    expect(contextChanged?.type).toBe("host.context_changed");

    const response = parseHostToInkadeMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.response",
      requestId: "req_42",
      payload: { ok: true, result: { threadId: "thr_1" } },
    });
    expect(response?.type).toBe("host.response");

    // Reject wrong protocol, missing requestId on host.response, unknown type, and primitives
    expect(parseHostToInkadeMessage(null)).toBeNull();
    expect(parseHostToInkadeMessage("host.hello")).toBeNull();
    expect(
      parseHostToInkadeMessage({
        protocol: "inkade.embed.v999",
        type: "host.navigate",
        payload: { path: "/docs/doc_1" },
      }),
    ).toBeNull();
    expect(
      parseHostToInkadeMessage({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.response",
        payload: { ok: true },
      }),
    ).toBeNull();
    expect(
      parseHostToInkadeMessage({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.unknown_command",
        payload: {},
      }),
    ).toBeNull();
    expect(
      parseHostToInkadeMessage({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.hello",
        payload: { hostId: "   " },
      }),
    ).toBeNull();
  });

  test("parseInkadeToHostMessage validates outbound events and requests", () => {
    const ready = parseInkadeToHostMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.ready",
      payload: { version: "1.0.0", currentPath: "/today" },
    });
    expect(ready?.type).toBe("inkade.ready");

    const status = parseInkadeToHostMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.status_changed",
      payload: { waitingCount: 2, unreadDocsCount: 5, activeToolCalls: 1 },
    });
    expect(status?.type).toBe("inkade.status_changed");

    const saveState = parseInkadeToHostMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.save_state_changed",
      payload: { state: "unsaved", leaveLosesWork: true },
    });
    expect(saveState?.type).toBe("inkade.save_state_changed");

    const spawn = parseInkadeToHostMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.request.spawn_thread",
      requestId: "req_spawn_1",
      payload: {
        documentId: "doc_1",
        documentTitle: "Spec",
        prompt: "Review section 2",
        title: "Review Spec",
      },
    });
    expect(spawn?.type).toBe("inkade.request.spawn_thread");

    const openThread = parseInkadeToHostMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.request.open_thread",
      requestId: "req_open_1",
      payload: {
        binding: {
          id: "bnd_1",
          documentId: "doc_1",
          adeKind: "bb",
          externalThreadId: "thr_99",
          title: "Refactor",
          status: "active",
        },
      },
    });
    expect(openThread?.type).toBe("inkade.request.open_thread");

    const copy = parseInkadeToHostMessage({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.request.copy",
      requestId: "req_copy_1",
      payload: { text: "copied text" },
    });
    expect(copy?.type).toBe("inkade.request.copy");

    // Reject missing requestId on request variants and negative counters
    expect(
      parseInkadeToHostMessage({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.copy",
        payload: { text: "missing req id" },
      }),
    ).toBeNull();
    expect(
      parseInkadeToHostMessage({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.status_changed",
        payload: { waitingCount: -1, unreadDocsCount: 0, activeToolCalls: 0 },
      }),
    ).toBeNull();
    expect(
      parseInkadeToHostMessage({
        protocol: "wrong.protocol",
        type: "inkade.ready",
        payload: { version: "1.0.0", currentPath: "/" },
      }),
    ).toBeNull();
  });

  test("inkadeRequestOpenUrlPayloadSchema and parseInkadeToHostMessage block dangerous schemes and allow only http(s)", () => {
    const allowedUrls = [
      "https://inkade.app/docs/guide",
      "http://127.0.0.1:4321/preview",
      "  https://example.com/path?q=1#top  ",
    ];
    for (const url of allowedUrls) {
      expect(inkadeRequestOpenUrlPayloadSchema.safeParse({ url }).success).toBe(true);
      const parsed = parseInkadeToHostMessage({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_url",
        requestId: "req_url_ok",
        payload: { url },
      });
      expect(parsed?.type).toBe("inkade.request.open_url");
    }

    const blockedUrls = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(document.domain)",
      "java\nscript:alert(1)",
      "java\tscript:alert(1)",
      "java\u0000script:alert(1)",
      "javascript&colon;alert(1)",
      "%6aavascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "mailto:ops@example.com",
      "//evil.example/phish",
      "/relative/path",
      "",
    ];
    for (const url of blockedUrls) {
      expect(inkadeRequestOpenUrlPayloadSchema.safeParse({ url }).success).toBe(false);
      expect(
        parseInkadeToHostMessage({
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.request.open_url",
          requestId: "req_url_bad",
          payload: { url },
        }),
      ).toBeNull();
    }
  });

  test("embed ticket and wrapper schemas enforce required non-empty fields", () => {
    expect(
      embedTicketResponseSchema.safeParse({
        ticket: "tkt_abc",
        expiresAt: "2026-12-06T01:00:00.000Z",
        ttlSeconds: 60,
      }).success,
    ).toBe(true);
    expect(
      embedTicketResponseSchema.safeParse({
        ticket: "tkt_abc",
        expiresAt: "2026-12-06T01:00:00.000Z",
        ttlSeconds: 0,
      }).success,
    ).toBe(false);
    expect(embedTicketExchangeInputSchema.parse({ ticket: "  tkt_1  " }).ticket).toBe("tkt_1");
    expect(
      embedCommandInputSchema.safeParse({
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.navigate",
          payload: { path: "/library" },
        },
      }).success,
    ).toBe(true);
    expect(
      embedShellEventInputSchema.safeParse({
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.place_changed",
          payload: { documentId: "doc_1", nodeId: "nod_2" },
        },
      }).success,
    ).toBe(true);
  });
});
