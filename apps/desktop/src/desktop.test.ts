import { describe, expect, test } from "bun:test";
import {
  createGlobalQuickCaptureShortcut,
  DEFAULT_QUICK_CAPTURE_SHORTCUT,
  DESKTOP_MENU_ACTION_EVENT,
  DESKTOP_SHORTCUT_CONFLICT_EVENT,
  detectTauriRuntime,
  dispatchDesktopNotification,
  formatInkadeDeepLink,
  getQuickCaptureShortcutStatus,
  hideMainWindow,
  openDeepLinkInMainWindow,
  parseInkadeDeepLink,
  pickDesktopDirectory,
  registerGlobalQuickCaptureShortcut,
  resolveTrayAttentionBadge,
  syncTrayWaitingInputCount,
  toggleQuickCaptureWindow,
  type TauriRuntimeBridge,
} from "./bridge.ts";

function createRecordingRuntime(
  responses: Readonly<Record<string, unknown>> = {},
): {
  readonly invoked: Array<{ command: string; args?: Record<string, unknown> | undefined }>;
  readonly runtime: TauriRuntimeBridge;
} {
  const invoked: Array<{ command: string; args?: Record<string, unknown> | undefined }> = [];
  const runtime: TauriRuntimeBridge = {
    invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
      invoked.push({ command, args });
      return Promise.resolve((command in responses ? responses[command] : undefined) as T);
    },
  };
  return { invoked, runtime };
}

describe("@inkade/desktop bridge", () => {
  test("parses inkade:// deep links across daily, doc, thread, capture, tasks, and settings", () => {
    expect(parseInkadeDeepLink("inkade://thread/bb/thr_123")).toEqual({
      kind: "thread",
      adeKind: "bb",
      externalThreadId: "thr_123",
      webPath: "/inbox",
    });

    expect(parseInkadeDeepLink("inkade://thread/paseo/ses_abc")).toEqual({
      kind: "thread",
      adeKind: "paseo",
      externalThreadId: "ses_abc",
      webPath: "/inbox",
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
      webPath: "/inbox",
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

  test("registers the global quick-capture shortcut via IPC", async () => {
    const { invoked, runtime } = createRecordingRuntime();

    const shortcut = await registerGlobalQuickCaptureShortcut(
      DEFAULT_QUICK_CAPTURE_SHORTCUT,
      runtime,
    );

    expect(shortcut).toEqual({
      accelerator: "CommandOrControl+Shift+Space",
      action: "toggle-quick-capture",
      webviewWindow: "quick-capture",
    });
    expect(invoked).toEqual([
      {
        command: "register_quick_capture_shortcut",
        args: { accelerator: "CommandOrControl+Shift+Space" },
      },
    ]);
  });

  test("toggles the quick-capture window via IPC", async () => {
    const { invoked, runtime } = createRecordingRuntime({ toggle_quick_capture: true });

    const visible = await toggleQuickCaptureWindow(true, runtime);

    expect(visible).toBe(true);
    expect(invoked).toEqual([
      {
        command: "toggle_quick_capture",
        args: { visible: true },
      },
    ]);
  });

  test("syncs tray waiting-input badge count via IPC", async () => {
    const { invoked, runtime } = createRecordingRuntime();

    const tray = await syncTrayWaitingInputCount(2, runtime);

    expect(tray.hasAttention).toBe(true);
    expect(tray.badgeText).toBe("2");
    expect(invoked).toEqual([
      {
        command: "update_tray_attention",
        args: { waitingCount: 2 },
      },
    ]);
  });

  test("dispatches desktop notifications via IPC", async () => {
    const { invoked, runtime } = createRecordingRuntime();

    const notified = await dispatchDesktopNotification(
      {
        title: "Session Waiting",
        body: "Session thr_1 needs approval",
        deepLink: "inkade://thread/bb/thr_1",
      },
      runtime,
    );

    expect(notified).toBe(true);
    expect(invoked).toEqual([
      {
        command: "send_desktop_notification",
        args: {
          title: "Session Waiting",
          body: "Session thr_1 needs approval",
          deepLink: "inkade://thread/bb/thr_1",
        },
      },
    ]);
  });

  test("opens a parsed deep link in the main window via IPC", async () => {
    const { invoked, runtime } = createRecordingRuntime();

    const route = await openDeepLinkInMainWindow("inkade://thread/bb/thr_1", runtime);

    expect(route?.webPath).toBe("/inbox");
    expect(invoked).toEqual([
      {
        command: "navigate_main_window",
        args: { path: "/inbox" },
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
    expect(parseInkadeDeepLink("inkade://doc/doc%2042")).toBeNull();
    expect(parseInkadeDeepLink("inkade://entity/document/doc%2042")).toEqual({
      kind: "entity",
      entityType: "document",
      entityId: "doc 42",
      webPath: "/docs/doc%2042",
    });
    expect(parseInkadeDeepLink("inkade://docs/doc_42#node=nod_7")).toEqual({
      kind: "document",
      documentId: "doc_42",
      nodeId: "nod_7",
      webPath: "/docs/doc_42?nodeId=nod_7",
    });
    expect(parseInkadeDeepLink("inkade://threads")).toEqual({
      kind: "threads",
      webPath: "/inbox",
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

  test("tauri.conf.json disables withGlobalTauri and pickDesktopDirectory requires { path, handle }", async () => {
    const parsed = (await Bun.file(
      new URL("../src-tauri/tauri.conf.json", import.meta.url),
    ).json()) as { app?: { withGlobalTauri?: boolean } };
    expect(parsed.app?.withGlobalTauri).toBe(false);

    const { runtime } = createRecordingRuntime({
      pick_directory: { path: "/Users/test/Mirror", handle: "mph_abc123" },
    });
    expect(await pickDesktopDirectory({ title: "Mirror" }, runtime)).toEqual({
      path: "/Users/test/Mirror",
      handle: "mph_abc123",
    });

    const { runtime: badRuntime } = createRecordingRuntime({
      pick_directory: "/Users/test/Mirror",
    });
    const rejection = await pickDesktopDirectory({ title: "Mirror" }, badRuntime).catch(
      (error: unknown) => error,
    );
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toMatch(/expected \{ path, handle \}/);
  });

  test("detectTauriRuntime works with __TAURI_INTERNALS__ (withGlobalTauri: false) and preserves __TAURI__.core compatibility", async () => {
    const g = globalThis as Record<string, unknown>;
    const prevTauri = Object.getOwnPropertyDescriptor(globalThis, "__TAURI__");
    const prevInternals = Object.getOwnPropertyDescriptor(globalThis, "__TAURI_INTERNALS__");
    try {
      delete g["__TAURI__"];
      delete g["__TAURI_INTERNALS__"];
      expect(detectTauriRuntime()).toBeNull();

      // Path 1: __TAURI_INTERNALS__ only
      const internalCalls: Array<{ cmd: string; args?: Record<string, unknown> | undefined }> = [];
      g["__TAURI_INTERNALS__"] = {
        invoke: <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
          internalCalls.push({ cmd, args });
          return Promise.resolve("from-internals" as T);
        },
      };
      const internalsBridge = detectTauriRuntime();
      expect(internalsBridge).not.toBeNull();
      // Without `transformCallback` the shell can invoke but cannot subscribe to events.
      expect(typeof internalsBridge?.listen).toBe("undefined");
      expect(await internalsBridge?.invoke("ping", { a: 1 })).toBe("from-internals");
      expect(internalCalls).toEqual([{ cmd: "ping", args: { a: 1 } }]);

      // Path 2: __TAURI__.core takes priority over __TAURI_INTERNALS__ and bridges __TAURI__.event.listen
      const coreCalls: Array<{ cmd: string; args?: Record<string, unknown> | undefined }> = [];
      const deliveredPayloads: unknown[] = [];
      g["__TAURI__"] = {
        core: {
          invoke: <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
            coreCalls.push({ cmd, args });
            return Promise.resolve("from-core" as T);
          },
        },
        event: {
          listen: (_event: string, cb: (ev: { readonly payload: unknown }) => void) => {
            cb({ payload: { ok: true } });
            return Promise.resolve(() => {});
          },
        },
      };
      const coreBridge = detectTauriRuntime();
      expect(coreBridge).not.toBeNull();
      expect(await coreBridge?.invoke("pong", { b: 2 })).toBe("from-core");
      expect(coreCalls).toEqual([{ cmd: "pong", args: { b: 2 } }]);
      await coreBridge?.listen?.("inkade://deep-link", (payload) => deliveredPayloads.push(payload));
      expect(deliveredPayloads).toEqual([{ ok: true }]);
    } finally {
      if (prevTauri) Object.defineProperty(globalThis, "__TAURI__", prevTauri);
      else delete g["__TAURI__"];
      if (prevInternals) Object.defineProperty(globalThis, "__TAURI_INTERNALS__", prevInternals);
      else delete g["__TAURI_INTERNALS__"];
    }
  });

  test("detectTauriRuntime registers real Tauri v2 internal event listeners when __TAURI__ is absent", async () => {
    const g = globalThis as Record<string, unknown>;
    const prevTauri = Object.getOwnPropertyDescriptor(globalThis, "__TAURI__");
    const prevInternals = Object.getOwnPropertyDescriptor(globalThis, "__TAURI_INTERNALS__");
    const prevEventInternals = Object.getOwnPropertyDescriptor(
      globalThis,
      "__TAURI_EVENT_PLUGIN_INTERNALS__",
    );
    const invokes: Array<{ cmd: string; args?: Record<string, unknown> | undefined }> = [];
    const callbacks = new Map<number, (eventData: unknown) => void>();
    const unregistered: number[] = [];
    const unregisteredListeners: Array<{ event: string; eventId: number }> = [];
    let nextCallbackId = 700;
    let nextEventId = 40;
    const receivedPayloads: unknown[] = [];
    try {
      delete g["__TAURI__"];
      delete g["__TAURI_EVENT_PLUGIN_INTERNALS__"];
      g["__TAURI_INTERNALS__"] = {
        invoke: (cmd: string, args?: Record<string, unknown>) => {
          invokes.push({ cmd, args });
          if (cmd === "plugin:event|listen") return Promise.resolve(++nextEventId);
          return Promise.resolve(null);
        },
        transformCallback: (cb: (eventData: unknown) => void) => {
          const id = nextCallbackId;
          nextCallbackId += 1;
          callbacks.set(id, cb);
          return id;
        },
        unregisterCallback: (id: number) => {
          unregistered.push(id);
          callbacks.delete(id);
        },
      };
      g["__TAURI_EVENT_PLUGIN_INTERNALS__"] = {
        unregisterListener: (event: string, eventId: number) => {
          unregisteredListeners.push({ event, eventId });
        },
      };

      const bridge = detectTauriRuntime();
      expect(bridge).not.toBeNull();
      expect(typeof bridge?.listen).toBe("function");

      const unlisten = await bridge!.listen!("inkade://deep-link", (payload) =>
        receivedPayloads.push(payload),
      );
      const listenCall = invokes.find((call) => call.cmd === "plugin:event|listen");
      expect(listenCall?.args).toEqual({
        event: "inkade://deep-link",
        target: { kind: "Any" },
        handler: 700,
      });
      expect(invokes.some((call) => call.cmd === "plugin:event|unlisten")).toBe(false);

      // Tauri v2 delivers `{ event, id, payload }`; only the payload reaches the handler.
      callbacks.get(700)?.({ event: "inkade://deep-link", id: 41, payload: "inkade://doc/doc_1" });
      expect(receivedPayloads).toEqual(["inkade://doc/doc_1"]);

      unlisten();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(invokes.find((call) => call.cmd === "plugin:event|unlisten")?.args).toEqual({
        event: "inkade://deep-link",
        eventId: 41,
      });
      expect(unregisteredListeners).toEqual([{ event: "inkade://deep-link", eventId: 41 }]);
      expect(unregistered).toEqual([700]);
      expect(callbacks.has(700)).toBe(false);
    } finally {
      if (prevTauri) Object.defineProperty(globalThis, "__TAURI__", prevTauri);
      else delete g["__TAURI__"];
      if (prevInternals) Object.defineProperty(globalThis, "__TAURI_INTERNALS__", prevInternals);
      else delete g["__TAURI_INTERNALS__"];
      if (prevEventInternals) {
        Object.defineProperty(globalThis, "__TAURI_EVENT_PLUGIN_INTERNALS__", prevEventInternals);
      } else {
        delete g["__TAURI_EVENT_PLUGIN_INTERNALS__"];
      }
    }
  });

  test("dispatchDesktopNotification falls back to Web Notification API only when permission is granted", async () => {
    const prevNotification = Object.getOwnPropertyDescriptor(globalThis, "Notification");
    const constructed: Array<{ title: string; body?: string | undefined }> = [];
    class FakeNotification {
      static permission: NotificationPermission = "denied";
      constructor(title: string, options?: NotificationOptions) {
        constructed.push({ title, body: options?.body });
      }
    }
    Object.defineProperty(globalThis, "Notification", {
      value: FakeNotification,
      configurable: true,
      writable: true,
    });
    try {
      expect(await dispatchDesktopNotification({ title: "Muted", body: "Nope" }, null)).toBe(false);
      expect(constructed).toHaveLength(0);

      FakeNotification.permission = "granted";
      expect(await dispatchDesktopNotification({ title: "Ping", body: "Ready" }, null)).toBe(true);
      expect(constructed).toEqual([{ title: "Ping", body: "Ready" }]);
    } finally {
      if (prevNotification) Object.defineProperty(globalThis, "Notification", prevNotification);
      else delete (globalThis as Record<string, unknown>)["Notification"];
    }
  });

  test("parses and formats inkade://inbox and plural inkade://docs deep links", () => {
    expect(
      parseInkadeDeepLink(
        "inkade://inbox?title=Note&text=Body&url=https%3A%2F%2Fexample.com&spaceId=spc_ignored",
      ),
    ).toEqual({
      kind: "inbox",
      title: "Note",
      text: "Body",
      url: "https://example.com",
      webPath: "/inbox?title=Note&text=Body&url=https%3A%2F%2Fexample.com",
    });
    expect(parseInkadeDeepLink("inkade://inbox")).toEqual({
      kind: "inbox",
      webPath: "/inbox",
    });
    expect(parseInkadeDeepLink("inkade://docs/doc_plural_1")).toEqual({
      kind: "document",
      documentId: "doc_plural_1",
      webPath: "/docs/doc_plural_1",
    });
    expect(parseInkadeDeepLink("inkade://docs")).toBeNull();
    expect(formatInkadeDeepLink({ kind: "inbox", title: "Hi", url: "https://a.test" })).toBe(
      "inkade://inbox?title=Hi&url=https%3A%2F%2Fa.test",
    );
    expect(formatInkadeDeepLink({ kind: "document", documentId: "doc_plural_1" })).toBe(
      "inkade://doc/doc_plural_1",
    );
  });

  test("parses and formats V2 task, project, entity, and workspace utility deep links", () => {
    expect(parseInkadeDeepLink("inkade://task/tsk_abc123#comment=cmt_xyz")).toEqual({
      kind: "task",
      taskId: "tsk_abc123",
      commentId: "cmt_xyz",
      webPath: "/tasks/tsk_abc123?commentId=cmt_xyz",
    });
    expect(parseInkadeDeepLink("inkade://project/prj_alpha")).toEqual({
      kind: "project",
      projectId: "prj_alpha",
      webPath: "/projects/prj_alpha",
    });
    expect(parseInkadeDeepLink("inkade://entity/workflow_state/wst_1")).toEqual({
      kind: "entity",
      entityType: "workflow_state",
      entityId: "wst_1",
      webPath: "/entities/workflow_state/wst_1",
    });
    expect(parseInkadeDeepLink("inkade://graph")).toEqual({ kind: "graph", webPath: "/graph" });
    expect(parseInkadeDeepLink("inkade://ask")).toEqual({ kind: "ask", webPath: "/search" });
    expect(parseInkadeDeepLink("inkade://connect")).toEqual({ kind: "connect", webPath: "/settings/integrations" });
    expect(parseInkadeDeepLink("inkade://trash")).toEqual({ kind: "trash", webPath: "/trash" });

    expect(
      formatInkadeDeepLink({ kind: "task", taskId: "tsk_abc123", commentId: "cmt_xyz" }),
    ).toBe("inkade://task/tsk_abc123#comment=cmt_xyz");
    expect(formatInkadeDeepLink({ kind: "project", projectId: "prj_alpha" })).toBe(
      "inkade://project/prj_alpha",
    );
    expect(
      formatInkadeDeepLink({
        kind: "entity",
        entityType: "workflow_state",
        entityId: "wst_1",
      }),
    ).toBe("inkade://entity/workflow_state/wst_1");
  });

  test("reads quick-capture shortcut status, validates malformed IPC payloads, and exposes hideMainWindow/event constants", async () => {
    expect(DESKTOP_SHORTCUT_CONFLICT_EVENT).toBe("inkade://shortcut-conflict");
    expect(DESKTOP_MENU_ACTION_EVENT).toBe("inkade://menu-action");

    expect(await getQuickCaptureShortcutStatus(null)).toBeNull();
    expect(await hideMainWindow(null)).toBe(false);

    const { invoked, runtime } = createRecordingRuntime({
      get_quick_capture_shortcut_status: {
        activeShortcut: "",
        configuredShortcut: DEFAULT_QUICK_CAPTURE_SHORTCUT,
        conflictError: "shortcut already registered",
      },
    });
    expect(await getQuickCaptureShortcutStatus(runtime)).toEqual({
      activeShortcut: "",
      configuredShortcut: DEFAULT_QUICK_CAPTURE_SHORTCUT,
      conflictError: "shortcut already registered",
    });
    expect(await hideMainWindow(runtime)).toBe(true);
    expect(invoked).toEqual([
      { command: "get_quick_capture_shortcut_status", args: undefined },
      { command: "hide_main_window", args: undefined },
    ]);

    const { runtime: badRuntime } = createRecordingRuntime({
      get_quick_capture_shortcut_status: { activeShortcut: 123 },
    });
    const rejection = await getQuickCaptureShortcutStatus(badRuntime).catch(
      (error: unknown) => error,
    );
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toMatch(/shortcutStatus/);
  });
});
