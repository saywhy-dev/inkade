import { describe, expect, test } from "bun:test";
import {
  createGlobalQuickCaptureShortcut,
  DEFAULT_QUICK_CAPTURE_SHORTCUT,
  detectTauriRuntime,
  dispatchDesktopNotification,
  formatInkadeDeepLink,
  openDeepLinkInMainWindow,
  parseInkadeDeepLink,
  registerGlobalQuickCaptureShortcut,
  resolveTrayAttentionBadge,
  syncTrayWaitingInputCount,
  toggleQuickCaptureWindow,
  type TauriRuntimeBridge,
} from "./bridge.ts";

describe("@inkade/desktop bridge", () => {
  test("parses inkade:// deep links across daily, doc, thread, capture, tasks, and settings", () => {
    expect(parseInkadeDeepLink("inkade://thread/bb/thr_123")).toEqual({
      kind: "thread",
      adeKind: "bb",
      externalThreadId: "thr_123",
      webPath: "/threads?ade=bb&threadId=thr_123",
    });

    expect(parseInkadeDeepLink("inkade://thread/paseo/ses_abc")).toEqual({
      kind: "thread",
      adeKind: "paseo",
      externalThreadId: "ses_abc",
      webPath: "/threads?ade=paseo&threadId=ses_abc",
    });

    expect(parseInkadeDeepLink("inkade://daily/2026-11-24?nodeId=nod_42")).toEqual({
      kind: "daily",
      date: "2026-11-24",
      nodeId: "nod_42",
      webPath: "/daily/2026-11-24?nodeId=nod_42",
    });

    expect(parseInkadeDeepLink("inkade://daily")).toEqual({
      kind: "daily",
      webPath: "/daily",
    });

    expect(parseInkadeDeepLink("inkade://doc/doc_xyz")).toEqual({
      kind: "document",
      documentId: "doc_xyz",
      webPath: "/docs/doc_xyz",
    });

    expect(
      parseInkadeDeepLink("inkade://capture?title=Hello&url=https%3A%2F%2Fexample.com&spaceId=spc_1"),
    ).toEqual({
      kind: "capture",
      title: "Hello",
      url: "https://example.com",
      spaceId: "spc_1",
      webPath: "/inbox?title=Hello&url=https%3A%2F%2Fexample.com&spaceId=spc_1",
    });

    expect(parseInkadeDeepLink("inkade://tasks")).toEqual({
      kind: "tasks",
      webPath: "/tasks",
    });

    expect(parseInkadeDeepLink("inkade://settings/tokens")).toEqual({
      kind: "settings",
      section: "tokens",
      webPath: "/settings/tokens",
    });
  });

  test("rejects invalid deep links and formats canonical inkade:// URLs", () => {
    expect(parseInkadeDeepLink("")).toBeNull();
    expect(parseInkadeDeepLink("https://inkade.local/docs/1")).toBeNull();
    expect(parseInkadeDeepLink("inkade://daily/2026-02-31")).toBeNull();
    expect(parseInkadeDeepLink("inkade://thread/bad!host/thr_1")).toBeNull();
    expect(parseInkadeDeepLink("inkade://thread//thr_1")).toBeNull();
    expect(parseInkadeDeepLink("inkade://doc")).toBeNull();

    expect(parseInkadeDeepLink("inkade://thread/cursor/cur_1")).toEqual({
      kind: "thread",
      adeKind: "cursor",
      externalThreadId: "cur_1",
      webPath: "/threads?ade=cursor&threadId=cur_1",
    });

    expect(
      formatInkadeDeepLink({
        kind: "thread",
        adeKind: "cursor",
        externalThreadId: "cur_99",
      }),
    ).toBe("inkade://thread/cursor/cur_99");
  });

  test("computes tray attention badge state cleanly", () => {
    expect(resolveTrayAttentionBadge(0)).toEqual({
      waitingCount: 0,
      hasAttention: false,
      badgeText: "",
      status: "idle",
    });

    expect(resolveTrayAttentionBadge(-4)).toEqual({
      waitingCount: 0,
      hasAttention: false,
      badgeText: "",
      status: "idle",
    });

    expect(resolveTrayAttentionBadge(3)).toEqual({
      waitingCount: 3,
      hasAttention: true,
      badgeText: "3",
      status: "attention",
    });

    expect(resolveTrayAttentionBadge(128)).toEqual({
      waitingCount: 128,
      hasAttention: true,
      badgeText: "99+",
      status: "attention",
    });
  });

  test("accepts well-formed accelerators and normalizes surrounding whitespace", () => {
    expect(createGlobalQuickCaptureShortcut()).toEqual({
      accelerator: "CommandOrControl+Shift+Space",
      action: "toggle-quick-capture",
      webviewWindow: "quick-capture",
    });

    const cases: Array<readonly [input: string, accelerator: string]> = [
      [" CommandOrControl + Shift + I ", "CommandOrControl+Shift+I"],
      ["Cmd+Space", "Cmd+Space"],
      ["Ctrl+Alt+Delete", "Ctrl+Alt+Delete"],
      ["Super+F24", "Super+F24"],
      ["Option+Shift+PageDown", "Option+Shift+PageDown"],
      ["Meta+9", "Meta+9"],
    ];
    for (const [input, accelerator] of cases) {
      expect(createGlobalQuickCaptureShortcut(input).accelerator).toBe(accelerator);
    }
  });

  test("rejects nonsensical accelerators before they reach the OS", () => {
    const rejected = [
      "",
      "   ",
      "Space",
      "Command",
      "Command+Shift",
      "foo+bar",
      "Command+Command+A",
      "Command+Shift+Shift+A",
      "Command+A+B",
      "Command+Shift+",
      "CommandOrControl+Shift+F25",
      "CommandOrControl+Shift+NotAKey",
    ];
    for (const accelerator of rejected) {
      expect(() => createGlobalQuickCaptureShortcut(accelerator)).toThrow(
        /Invalid global shortcut accelerator/,
      );
    }
  });

  test("propagates register_quick_capture_shortcut IPC failures", async () => {
    const runtime: TauriRuntimeBridge = {
      invoke<T>(command: string): Promise<T> {
        expect(command).toBe("register_quick_capture_shortcut");
        return Promise.reject(new Error("shortcut already in use"));
      },
    };

    const rejection = await registerGlobalQuickCaptureShortcut(
      "CommandOrControl+Shift+I",
      runtime,
    ).catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toBe("shortcut already in use");
  });

  test("never invokes the shortcut IPC command for an invalid accelerator", async () => {
    let invocations = 0;
    const runtime: TauriRuntimeBridge = {
      invoke<T>(): Promise<T> {
        invocations += 1;
        return Promise.resolve(undefined as T);
      },
    };

    const rejection = await registerGlobalQuickCaptureShortcut("foo+bar", runtime).catch(
      (error: unknown) => error,
    );
    expect((rejection as Error).message).toContain("Invalid global shortcut accelerator");
    expect(invocations).toBe(0);
  });

  test("validates and invokes Tauri v2 shortcut, tray, notification, and deep-link IPC commands", async () => {
    const invoked: Array<{ command: string; args?: Record<string, unknown> | undefined }> = [];
    const mockRuntime: TauriRuntimeBridge = {
      invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
        invoked.push({ command, args });
        if (command === "toggle_quick_capture") {
          return Promise.resolve(true as T);
        }
        return Promise.resolve(undefined as T);
      },
    };

    const shortcut = await registerGlobalQuickCaptureShortcut(
      DEFAULT_QUICK_CAPTURE_SHORTCUT,
      mockRuntime,
    );
    expect(shortcut).toEqual({
      accelerator: "CommandOrControl+Shift+Space",
      action: "toggle-quick-capture",
      webviewWindow: "quick-capture",
    });
    expect(() => createGlobalQuickCaptureShortcut("Space")).toThrow();

    const visible = await toggleQuickCaptureWindow(true, mockRuntime);
    expect(visible).toBe(true);

    const tray = await syncTrayWaitingInputCount(2, mockRuntime);
    expect(tray.hasAttention).toBe(true);

    const notified = await dispatchDesktopNotification(
      {
        title: "ADE Waiting",
        body: "Thread thr_1 needs approval",
        deepLink: "inkade://thread/bb/thr_1",
      },
      mockRuntime,
    );
    expect(notified).toBe(true);

    const route = await openDeepLinkInMainWindow("inkade://thread/bb/thr_1", mockRuntime);
    expect(route?.webPath).toBe("/threads?ade=bb&threadId=thr_1");

    expect(invoked).toEqual([
      {
        command: "register_quick_capture_shortcut",
        args: { accelerator: "CommandOrControl+Shift+Space" },
      },
      {
        command: "toggle_quick_capture",
        args: { visible: true },
      },
      {
        command: "update_tray_attention",
        args: { waitingCount: 2 },
      },
      {
        command: "send_desktop_notification",
        args: {
          title: "ADE Waiting",
          body: "Thread thr_1 needs approval",
          deepLink: "inkade://thread/bb/thr_1",
        },
      },
      {
        command: "navigate_main_window",
        args: { path: "/threads?ade=bb&threadId=thr_1" },
      },
    ]);
  });

  test("falls back safely when running outside Tauri runtime", async () => {
    expect(await toggleQuickCaptureWindow(false, null)).toBe(false);
    expect((await syncTrayWaitingInputCount(5, null)).badgeText).toBe("5");
    expect(await dispatchDesktopNotification({ title: "T", body: "B" }, null)).toBe(false);
    expect((await openDeepLinkInMainWindow("inkade://tasks", null))?.webPath).toBe("/tasks");
  });

  test("preserves %20 encoding without double-encoding and supports extended core routes", () => {
    expect(parseInkadeDeepLink("inkade://doc/doc%2042")).toEqual({
      kind: "document",
      documentId: "doc 42",
      webPath: "/docs/doc%2042",
    });
    expect(parseInkadeDeepLink("inkade://docs/doc%2042#node=nod_7")).toEqual({
      kind: "document",
      documentId: "doc 42",
      nodeId: "nod_7",
      webPath: "/docs/doc%2042?nodeId=nod_7",
    });
    expect(parseInkadeDeepLink("inkade://threads")).toEqual({
      kind: "threads",
      webPath: "/threads",
    });
    expect(parseInkadeDeepLink("inkade://library")).toEqual({
      kind: "library",
      webPath: "/library",
    });
    expect(parseInkadeDeepLink("inkade://pdf/doc_pdf1#page=3")).toEqual({
      kind: "pdf",
      documentId: "doc_pdf1",
      page: 3,
      webPath: "/docs/doc_pdf1?page=3",
    });
  });

  test("detects Tauri v2 runtime via narrowed globals without unsafe casts", async () => {
    expect(detectTauriRuntime()).toBeNull();

    const g = globalThis as Record<string, unknown>;
    const prevTauri = g.__TAURI__;
    const prevInternals = g.__TAURI_INTERNALS__;
    try {
      let lastCmd = "";
      g.__TAURI__ = {
        core: {
          invoke: (cmd: string) => {
            lastCmd = cmd;
            return Promise.resolve("ok");
          },
        },
        event: {
          listen: (_ev: string, handler: (ev: { payload: unknown }) => void) => {
            handler({ payload: { count: 2 } });
            return Promise.resolve(() => {});
          },
        },
      };
      const runtime = detectTauriRuntime();
      expect(runtime).not.toBeNull();
      expect(await runtime!.invoke("ping")).toBe("ok");
      expect(lastCmd).toBe("ping");

      let receivedPayload: unknown;
      await runtime!.listen?.("tray", (payload) => {
        receivedPayload = payload;
      });
      expect(receivedPayload).toEqual({ count: 2 });

      delete g.__TAURI__;
      g.__TAURI_INTERNALS__ = {
        invoke: (cmd: string) => Promise.resolve(`internal:${cmd}`),
      };
      const fallbackRuntime = detectTauriRuntime();
      expect(await fallbackRuntime!.invoke("hello")).toBe("internal:hello");
    } finally {
      if (prevTauri === undefined) {
        delete g.__TAURI__;
      } else {
        g.__TAURI__ = prevTauri;
      }
      if (prevInternals === undefined) {
        delete g.__TAURI_INTERNALS__;
      } else {
        g.__TAURI_INTERNALS__ = prevInternals;
      }
    }
  });
});
