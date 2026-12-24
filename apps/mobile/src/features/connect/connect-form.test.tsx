import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { enUS } from "@inkade/i18n";
import React, { act } from "react";
import { emitMockKeyboardEvent, setMockScreenFocused } from "../../test-utils/rn-mock-host-env.ts";
import {
  capturePendingDeepLink,
  clearPendingDeepLink,
  peekPendingDeepLink,
} from "../../shell/pending-deep-link.ts";
import { useAppStore } from "../../store/app-store.ts";
import { createOfflineFallbackWhoami } from "../../store/whoami-cache.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let ConnectScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;
let clipboardRaw = "";
let clipboardReject = false;
let clipboardReadAttempted = false;

beforeAll(async () => {
  await ensureRnModuleMocks();
  void mock.module("expo-clipboard", () => ({
    getStringAsync: () => {
      clipboardReadAttempted = true;
      return clipboardReject
        ? Promise.reject(new Error("clipboard permission denied"))
        : Promise.resolve(clipboardRaw);
    },
    setStringAsync: () => Promise.resolve(true),
  }));
  ConnectScreen = (await import("../../../app/connect.tsx")).default;
});

beforeEach(() => {
  clipboardRaw = "";
  clipboardReject = false;
  clipboardReadAttempted = false;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function getTextInputs(
  screen: RenderedMobileScreen,
): readonly (HTMLInputElement | HTMLTextAreaElement)[] {
  return Array.from(
    screen.container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"),
  );
}

describe("Connect clipboard URL banner and recovery guidance", () => {
  test("shows clipboard banner without overwriting input, preserves contract, and applies + dismisses on tap", async () => {
    clipboardRaw = "https://notes.example.com///";
    const screen = await renderMobileScreen(<ConnectScreen />, { connected: false });
    activeScreen = screen;

    const banner = await screen.waitFor(() =>
      screen.queryByTestId("connect-clipboard-url-banner"),
    );
    expect(banner.textContent).toContain("https://notes.example.com");
    expect(banner.textContent).toContain(enUS.mobile.connect.clipboardUrlApply);

    // Existing Android smoke contract: EditText order [0]=Server URL, [1]=API Token,
    // connect-auth-mode-* testIDs, and Verify & Connect CTA label.
    const inputs = getTextInputs(screen);
    expect(inputs).toHaveLength(2);
    expect(inputs[0]?.placeholder).toBe(enUS.mobile.connect.serverUrlPlaceholder);
    expect(inputs[1]?.placeholder).toBe(enUS.mobile.connect.tokenPlaceholder);
    expect(inputs[0]?.value).toBe("http://127.0.0.1:3456");
    expect(screen.getByTestId("connect-auth-mode-segmented")).toBeTruthy();
    expect(screen.getByTestId("connect-auth-mode-token")).toBeTruthy();
    expect(screen.getByTestId("connect-auth-mode-local-auto")).toBeTruthy();
    expect(screen.getByText("Verify & Connect").closest("button")).not.toBeNull();

    await screen.press(banner);
    await screen.waitFor(() => screen.queryByTestId("connect-clipboard-url-banner") === null);
    const appliedInputs = getTextInputs(screen);
    expect(appliedInputs).toHaveLength(2);
    expect(appliedInputs[0]?.value).toBe("https://notes.example.com");
    expect(appliedInputs[1]?.placeholder).toBe(enUS.mobile.connect.tokenPlaceholder);

    // Dismissed suggestion stays hidden even if the user edits the server URL afterwards.
    await screen.changeText(appliedInputs[0]!, "https://other.example.com");
    await screen.waitFor(() => appliedInputs[0]?.value === "https://other.example.com");
    expect(screen.queryByTestId("connect-clipboard-url-banner")).toBeNull();
  });

  test("ignores clipboard permission failures without crashing or showing error UI", async () => {
    clipboardReject = true;
    const screen = await renderMobileScreen(<ConnectScreen />, { connected: false });
    activeScreen = screen;

    await screen.waitFor(() => clipboardReadAttempted);
    await screen.waitFor(() => screen.queryByTestId("connect-auth-mode-segmented"));
    expect(screen.queryByTestId("connect-clipboard-url-banner")).toBeNull();
    expect(screen.container.querySelector('[role="alert"]')).toBeNull();
    expect(screen.queryByText(enUS.mobile.connect.errorRecoveryHint)).toBeNull();
    expect(getTextInputs(screen)[0]?.value).toBe("http://127.0.0.1:3456");
  });

  test("does not show banner when clipboard URL matches current server URL after normalization", async () => {
    clipboardRaw = "http://127.0.0.1:3456///";
    const screen = await renderMobileScreen(<ConnectScreen />, { connected: false });
    activeScreen = screen;

    await screen.waitFor(() => clipboardReadAttempted);
    await screen.waitFor(() => screen.queryByTestId("connect-auth-mode-segmented"));
    expect(screen.queryByTestId("connect-clipboard-url-banner")).toBeNull();
  });

  test("shows calm recovery hint alongside displayed connection error", async () => {
    const screen = await renderMobileScreen(<ConnectScreen />, { connected: false });
    activeScreen = screen;

    const urlInput = screen.getByPlaceholder(enUS.mobile.connect.serverUrlPlaceholder);
    const tokenInput = screen.getByPlaceholder(enUS.mobile.connect.tokenPlaceholder);
    await screen.changeText(urlInput, "https://unreachable.example.test");
    await screen.changeText(tokenInput, "tok_retry");
    globalThis.fetch = Object.assign(
      () => Promise.reject(new Error("Failed to fetch")),
      { preconnect: () => undefined },
    );

    const connectBtn = screen.getByText(enUS.mobile.connect.connectButton).closest("button");
    expect(connectBtn).not.toBeNull();
    await screen.press(connectBtn!);

    const alert = await screen.waitFor(() => screen.container.querySelector('[role="alert"]'));
    const expectedError = enUS.mobile.connect.connectionFailed.replace(
      "{{error}}",
      enUS.mobile.connect.networkUnreachableHint,
    );
    await screen.waitFor(() => alert.textContent?.includes(expectedError));
    expect(alert.textContent).toContain(enUS.mobile.connect.errorRecoveryHint);
    expect(screen.queryByTestId("connect-clipboard-url-banner")).toBeNull();
  });

  test("a successful interactive connection dispatches its deep link exactly once", async () => {
    const screen = await renderMobileScreen(<ConnectScreen />, { connected: false });
    activeScreen = screen;
    await screen.press(screen.getByTestId("connect-auth-mode-local-auto"));
    const path = "/doc/doc_interactive_42?page=2";
    expect(capturePendingDeepLink(path)).toBe(true);
    const button = screen.getByText("Verify & Connect").closest("button");
    if (!button) throw new Error("Missing connect button");
    await screen.press(button);
    await screen.waitFor(() => screen.routerCalls.length > 0);
    expect(screen.routerCalls).toEqual([{ method: "replace", target: path }]);
    expect(screen.queryByTestId("expo-router-redirect")).toBeNull();
    expect(peekPendingDeepLink()).toBeNull();
  });

  test("a background gate leaves the deep link for the focused screen", async () => {
    const IndexGateScreen = (await import("../../../app/index.tsx")).default;
    const screen = await renderMobileScreen(<IndexGateScreen />, { connected: false });
    activeScreen = screen;
    act(() => setMockScreenFocused(false));
    const path = "/doc/doc_visible_only";
    expect(capturePendingDeepLink(path)).toBe(true);
    act(() => useAppStore.getState().setConnectionReady({
      baseUrl: "https://mock.inkade.test",
      authMode: "token",
      token: "tok_gate",
      whoami: createOfflineFallbackWhoami("token"),
    }));
    expect(screen.routerCalls).toHaveLength(0);
    expect(peekPendingDeepLink()).toBe(path);
    act(() => setMockScreenFocused(true));
    expect(screen.routerCalls).toEqual([{ method: "replace", target: path }]);
    expect(peekPendingDeepLink()).toBeNull();
  });

  test("StrictMode double-render does not drop pendingDeepLink on ConnectScreen or IndexGateScreen", async () => {
    const IndexGateScreen = (await import("../../../app/index.tsx")).default;
    let gateScreen: RenderedMobileScreen | null = null;
    try {
      const screen = await renderMobileScreen(
        <React.StrictMode>
          <ConnectScreen />
        </React.StrictMode>,
        { connected: false },
      );
      activeScreen = screen;
      capturePendingDeepLink("/doc/doc_strict_42?page=3");
      act(() => useAppStore.getState().setConnectionReady({
        baseUrl: "https://mock.inkade.test",
        authMode: "token",
        token: "tok_strict",
        whoami: createOfflineFallbackWhoami("token"),
      }));
      await screen.waitFor(() =>
        screen.routerCalls.some(
          (c) => c.method === "replace" && c.target === "/doc/doc_strict_42?page=3",
        ),
      );
      expect(screen.routerCalls).toEqual([{ method: "replace", target: "/doc/doc_strict_42?page=3" }]);
      expect(screen.queryByTestId("expo-router-redirect")).toBeNull();
      expect(peekPendingDeepLink()).toBeNull();

      await screen.unmount();
      activeScreen = null;
      gateScreen = await renderMobileScreen(
        <React.StrictMode>
          <IndexGateScreen />
        </React.StrictMode>,
        { connected: false },
      );
      capturePendingDeepLink("/doc/doc_gate_99");
      act(() => useAppStore.getState().setConnectionConnecting("https://mock.inkade.test", "token"));
      expect(peekPendingDeepLink()).toBe("/doc/doc_gate_99");
      act(() => useAppStore.getState().setConnectionReady({
        baseUrl: "https://mock.inkade.test",
        authMode: "token",
        token: "tok_gate",
        whoami: createOfflineFallbackWhoami("token"),
      }));
      await gateScreen.waitFor(() =>
        gateScreen!.routerCalls.some(
          (c) => c.method === "replace" && c.target === "/doc/doc_gate_99",
        ),
      );
      expect(gateScreen.routerCalls).toEqual([{ method: "replace", target: "/doc/doc_gate_99" }]);
      expect(gateScreen.queryByTestId("expo-router-redirect")).toBeNull();
      expect(peekPendingDeepLink()).toBeNull();
    } finally {
      await gateScreen?.unmount();
      clearPendingDeepLink();
    }
  });

  test("tucks technical help into collapsible drawer and supports keepLocalOnly in local_only mode", async () => {
    const { createLocalVaultId } = await import("../../storage/local-vault-id.ts");
    const screen = await renderMobileScreen(<ConnectScreen />, { connected: false });
    activeScreen = screen;

    expect(screen.queryByTestId("connect-help-section")).toBeTruthy();
    expect(screen.queryByTestId("connect-help-content")).toBeNull();
    await screen.press(screen.getByTestId("connect-help-toggle"));
    await screen.waitFor(() => screen.queryByTestId("connect-help-content"));
    expect(screen.getByTestId("connect-help-content").textContent).toContain(
      enUS.mobile.connect.helpProtocolNote,
    );

    const vaultId = createLocalVaultId();
    act(() => {
      useAppStore.getState().setLocalVaultSession(vaultId);
    });
    const keepBtn = await screen.waitFor(() =>
      screen.queryByTestId("connect-keep-local-only-btn"),
    );
    await screen.press(keepBtn);
    await screen.waitFor(() =>
      screen.routerCalls.some((call) => call.method === "replace" && call.target === "/(tabs)/daily"),
    );
    expect(useAppStore.getState().activeLocalVaultId).toBe(vaultId);
    act(() => {
      useAppStore.getState().clearConnection();
    });
  });

  test("local_only login verifies target preflight without purging local vault, then starts migration via adapter", async () => {
    const { Database } = await import("bun:sqlite");
    const { createLocalVaultId } = await import("../../storage/local-vault-id.ts");
    const { registerLocalVault } = await import("../../storage/local-vault-registry.ts");
    const { openLocalVaultStore } = await import("../../storage/local-vault-store.ts");
    const { createLocalVaultSession } = await import("../../api/local-vault-session.ts");
    const { MobileSdkSyncProvider } = await import("../../providers/MobileSdkSyncProvider.tsx");
    const { useConnectFirstBindController } = await import("./useConnectFirstBindController.ts");
    const { useConnectForm } = await import("../../api/useConnectForm.ts");
    const { ConnectFirstBindPanel } = await import("./ConnectFirstBindPanel.tsx");

    const vaultId = createLocalVaultId();
    const db = new Database(":memory:");
    const exec = {
      exec(sql: string) {
        db.exec(sql);
        return Promise.resolve();
      },
      run(sql: string, params?: readonly unknown[]) {
        const stmt = db.prepare(sql);
        const info = stmt.run(...((params ?? []) as Parameters<typeof stmt.run>));
        return Promise.resolve({ changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) });
      },
      get<T>(sql: string, params?: readonly unknown[]) {
        const stmt = db.prepare(sql);
        return Promise.resolve((stmt.get(...((params ?? []) as Parameters<typeof stmt.get>)) as T | null) ?? null);
      },
      all<T>(sql: string, params?: readonly unknown[]) {
        const stmt = db.prepare(sql);
        return Promise.resolve(stmt.all(...((params ?? []) as Parameters<typeof stmt.all>)) as T[]);
      },
    };
    const handle = await openLocalVaultStore(vaultId, { executor: exec });
    const session = await createLocalVaultSession({ vaultId, storeHandle: handle });
    const adapterCalls: string[] = [];
    const executeAdapter: NonNullable<
      Parameters<typeof useConnectFirstBindController>[0]["executeAdapter"]
    > = async (mode, opts) => {
      adapterCalls.push(mode);
      await opts.onAtomicSwitch?.(opts.expectedBinding);
      return {
        phase: "completed",
        runId: opts.runId,
        sourceVaultId: opts.sourceVaultId,
        binding: opts.expectedBinding,
        migratedEntities: 0,
        migratedBlobs: 0,
      };
    };
    const whoami = createOfflineFallbackWhoami("local-auto");

    function Harness() {
      const ctrl = useConnectFirstBindController({
        isReauth: false,
        executeAdapter,
      });
      const form = useConnectForm({
        isReauth: false,
        onLocalVaultFirstBindVerified: ctrl.handleTargetVerified,
        probeTarget: () => Promise.resolve({
          whoami,
          canWrite: true,
          binding: {
            targetOrigin: "https://mock.inkade.test",
            serverInstanceId: "srv_1",
            workspaceId: whoami.workspaceId,
            principalKey: "token:tok_1",
          },
          preflight: {
            state: "truly_empty",
            workspaceId: whoami.workspaceId,
            pristineSeedDocuments: [],
            userDocumentCount: 0,
            userTaskCount: 0,
            userProjectCount: 0,
          },
        }),
      });
      return (
        <>
          <button data-testid="set-local-auto" onClick={() => form.setField("authMode", "local-auto")}>local-auto</button>
          <button data-testid="trigger-verify" data-auth-mode={form.form.authMode} onClick={() => void form.handleConnect()}>verify</button>
          {form.displayedError ? <div data-testid="verify-err">{form.displayedError}</div> : null}
          <ConnectFirstBindPanel
            isLocalVaultActive={ctrl.isLocalVaultActive}
            isReauth={false}
            pendingCheckpoint={ctrl.pendingCheckpoint}
            readyEmptyTarget={ctrl.readyEmptyTarget}
            nonEmptyPromptVisible={ctrl.nonEmptyPromptVisible}
            pristineSeedCount={ctrl.pristineSeedCount}
            pristineSeedDocs={ctrl.pristineSeedDocs}
            migrationBusy={ctrl.migrationBusy}
            onStartMigration={ctrl.handleStartMigration}
            onKeepLocalOnly={ctrl.handleKeepLocalOnly}
            onResumeMigration={ctrl.handleResumeMigration}
            onAbandonMigration={() => void ctrl.handleAbandonMigration()}
            onConfirmPurgePristineSeeds={ctrl.handleConfirmPurgePristineSeeds}
            onNonEmptySwitchWorkspace={ctrl.handleNonEmptySwitchWorkspace}
            onNonEmptyLoginWithoutUpload={() => void ctrl.handleNonEmptyLoginWithoutUpload()}
            onNonEmptyCancel={ctrl.handleNonEmptyCancel}
          />
        </>
      );
    }

    const screen = await renderMobileScreen(
      <MobileSdkSyncProvider localVaultSession={session}>
        <Harness />
      </MobileSdkSyncProvider>,
      { connected: false },
    );
    activeScreen = screen;
    act(() => {
      registerLocalVault(vaultId);
      useAppStore.getState().setLocalVaultSession(vaultId);
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      (input: RequestInfo | URL) => {
        let url = "";
        if (typeof input === "string") {
          url = input;
        } else if (input instanceof URL) {
          url = input.href;
        } else {
          url = input.url;
        }
        if (url.includes("/health")) {
          return Promise.resolve(new Response(JSON.stringify({ ok: true, status: "ok" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }));
        }
        if (url.includes("/whoami")) {
          return Promise.resolve(new Response(JSON.stringify(whoami), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }));
        }
        return Promise.resolve(new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }));
      },
      { preconnect: () => undefined },
    );
    try {
      await screen.press(screen.getByTestId("set-local-auto"));
      await screen.waitFor(() => screen.getByTestId("trigger-verify").getAttribute("data-auth-mode") === "local-auto");
      await screen.press(screen.getByTestId("trigger-verify"));
      const startBtn = await screen.waitFor(() => {
        const errEl = screen.queryByTestId("verify-err");
        if (errEl?.textContent) throw new Error(`handleConnect failed: ${errEl.textContent}`);
        return screen.queryByTestId("connect-start-migration-btn");
      });
      expect(useAppStore.getState().activeLocalVaultId).toBe(vaultId);
      expect(useAppStore.getState().sessionMode).toBe("local_only");
      await screen.press(startBtn);
      await screen.waitFor(() => {
        if (!adapterCalls.includes("start")) {
          const toasts = useAppStore.getState().toasts.map((x) => x.message).join(" | ");
          throw new Error(`adapter not called yet; toasts=${toasts}`);
        }
        return true;
      });
      await screen.waitFor(() => {
        if (useAppStore.getState().connection.status !== "connected") {
          const toasts = useAppStore.getState().toasts.map((x) => x.message).join(" | ");
          throw new Error(`not connected; status=${useAppStore.getState().connection.status}; toasts=${toasts}`);
        }
        return true;
      });
      expect(adapterCalls).toEqual(["start"]);
    } finally {
      globalThis.fetch = originalFetch;
      await session.dispose();
      db.close();
      act(() => {
        useAppStore.getState().clearConnection();
      });
    }
  });

  test("keeps generous ScrollView bottom padding on Android when IME opens", async () => {
    const rn = await import("react-native");
    const origOs = rn.Platform.OS;
    (rn.Platform as { OS: string }).OS = "android";
    try {
      const screen = await renderMobileScreen(<ConnectScreen />, {
        connected: false,
        safeAreaInsets: { top: 24, bottom: 24, left: 0, right: 0 },
      });
      activeScreen = screen;

      const readScrollBottomPadding = (): number | undefined => {
        const scrollNode = Array.from(screen.container.querySelectorAll("[data-content-style]")).find(
          (el) => el.getAttribute("data-content-style")?.includes("paddingBottom"),
        );
        if (!scrollNode) return undefined;
        const parsed = JSON.parse(scrollNode.getAttribute("data-content-style") ?? "{}") as {
          paddingBottom?: number;
        };
        return parsed.paddingBottom;
      };

      await screen.waitFor(() => screen.queryByTestId("connect-auth-mode-segmented"));
      expect(readScrollBottomPadding()).toBe(48);

      act(() => {
        emitMockKeyboardEvent("keyboardDidShow", {
          endCoordinates: { height: 336, screenX: 0, screenY: 508 },
        });
      });

      await screen.waitFor(() =>
        Array.from(screen.container.querySelectorAll("[data-style]")).some((el) => {
          const parsed = JSON.parse(el.getAttribute("data-style") ?? "{}") as {
            paddingBottom?: number;
          };
          return typeof parsed.paddingBottom === "number" && parsed.paddingBottom >= 336;
        }),
      );

      const paddingWithIme = await screen.waitFor(() => readScrollBottomPadding());
      expect(paddingWithIme).toBeGreaterThanOrEqual(48);
      expect(paddingWithIme).not.toBe(20);
    } finally {
      (rn.Platform as { OS: string }).OS = origOs;
    }
  });
});
