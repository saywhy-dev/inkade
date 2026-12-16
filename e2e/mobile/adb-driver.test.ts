import { existsSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import {
  decodeXmlEntities,
  detectFatalLogcatEntries,
  escapeAdbInputText,
  parseBounds,
  parseOnlineDeviceSerials,
  parseUiAutomatorNodes,
  waitForUiNode,
  type UiAutomatorSource,
  type UiNode,
} from "./adb-driver.ts";
import { startAndSeedMobileSmokeServer } from "./smoke-seed.ts";

const SAMPLE_UIAUTOMATOR_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="app.inkade.mobile" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" bounds="[0,0][1080,2400]">
    <node index="0" text="Verify &amp; Connect" resource-id="app.inkade.mobile:id/connect-submit-btn" class="android.widget.Button" package="app.inkade.mobile" content-desc="Verify &amp; Connect &lt;primary&gt;" checkable="false" checked="false" clickable="true" enabled="true" bounds="[80,1200][1000,1340]" />
    <node index="1" text="Dark" resource-id="settings-surface-dark" class="android.view.ViewGroup" package="app.inkade.mobile" content-desc="Dark" checkable="true" checked="true" clickable="true" enabled="true" selected="true" bounds="[100,400][300,500]" />
    <node index="2" text="Invalid Bounds" resource-id="bad-node" class="android.widget.TextView" package="app.inkade.mobile" content-desc="" clickable="false" checked="false" bounds="[500,500][100,200]" />
  </node>
</hierarchy>`;

describe("adb-driver pure parsers & deterministic waits", () => {
  test("decodeXmlEntities decodes named, decimal, and hex XML entities", () => {
    expect(decodeXmlEntities("A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos; &#65; &#x42;")).toBe(
      `A & B <C> "D" 'E' A B`,
    );
  });

  test("parseBounds extracts coordinates and integer center point while rejecting invalid bounds", () => {
    expect(parseBounds("[80,1200][1000,1340]")).toEqual({
      bounds: { left: 80, top: 1200, right: 1000, bottom: 1340 },
      center: { x: 540, y: 1270 },
    });
    expect(parseBounds("[11,21][20,30]")).toEqual({
      bounds: { left: 11, top: 21, right: 20, bottom: 30 },
      center: { x: 16, y: 26 },
    });
    expect(parseBounds("[500,500][100,200]")).toBeNull();
    expect(parseBounds("malformed")).toBeNull();
  });

  test("parseUiAutomatorNodes parses nested & self-closing nodes with decoded attributes", () => {
    const nodes = parseUiAutomatorNodes(SAMPLE_UIAUTOMATOR_XML);
    expect(nodes).toHaveLength(3);

    const root = nodes[0]!;
    expect(root.className).toBe("android.widget.FrameLayout");
    expect(root.center).toEqual({ x: 540, y: 1200 });

    const submit = nodes[1]!;
    expect(submit).toEqual({
      resourceId: "app.inkade.mobile:id/connect-submit-btn",
      text: "Verify & Connect",
      contentDesc: "Verify & Connect <primary>",
      className: "android.widget.Button",
      packageName: "app.inkade.mobile",
      bounds: { left: 80, top: 1200, right: 1000, bottom: 1340 },
      center: { x: 540, y: 1270 },
      clickable: true,
      checked: false,
      selected: false,
    });

    const dark = nodes[2]!;
    expect(dark.resourceId).toBe("settings-surface-dark");
    expect(dark.checked).toBe(true);
    expect(dark.selected).toBe(true);
    expect(dark.clickable).toBe(true);
    expect(dark.center).toEqual({ x: 200, y: 450 });
  });

  test("detectFatalLogcatEntries flags target crashes, RN unhandled errors, and target ANRs while ignoring unrelated processes", () => {
    const logcat = [
      "04-12 10:00:00.100  1100  1100 I ReactNativeJS: Running \"main\" with {\"rootTag\":1}",
      "04-12 10:00:00.200  1100  1100 D AndroidRuntime: Shutting down VM",
      "04-12 10:00:01.000  2200  2200 E AndroidRuntime: FATAL EXCEPTION: main",
      "04-12 10:00:01.001  2200  2200 E AndroidRuntime: Process: com.unrelated.vendor, PID: 2200",
      "04-12 10:00:01.002  2200  2200 E AndroidRuntime: java.lang.IllegalStateException: ignore me",
      "04-12 10:00:02.000  1024  1088 E ActivityManager: ANR in com.android.systemui",
      "04-12 10:00:03.000  4512  4512 E AndroidRuntime: FATAL EXCEPTION: main",
      "04-12 10:00:03.001  4512  4512 E AndroidRuntime: Process: app.inkade.mobile, PID: 4512",
      "04-12 10:00:03.002  4512  4512 E AndroidRuntime: java.lang.NullPointerException: bridge null",
      "04-12 10:00:04.000  4512  4580 E ReactNativeJS: Unhandled JS Exception: TypeError: undefined is not a function",
      "04-12 10:00:05.000  1024  1088 E ActivityManager: ANR in app.inkade.mobile (app.inkade.mobile/.MainActivity)",
    ].join("\n");

    const hits = detectFatalLogcatEntries(logcat, "app.inkade.mobile");
    expect(hits.map((h) => [h.lineNumber, h.category])).toEqual([
      [7, "fatal_exception"],
      [9, "android_runtime"],
      [10, "react_native_js"],
      [11, "anr"],
    ]);
  });

  test("detectFatalLogcatEntries returns empty array for clean healthy Android logcat", () => {
    const cleanLog = [
      "04-12 10:00:00.100  4512  4512 I ReactNativeJS: Running \"main\"",
      "04-12 10:00:00.500  4512  4580 I InkadeOfflineShell: served /mobile-editor/preload",
      "04-12 10:00:01.000  4512  4512 D AndroidRuntime: Shutting down VM",
    ].join("\n");
    expect(detectFatalLogcatEntries(cleanLog, "app.inkade.mobile")).toEqual([]);
  });

  test("escapeAdbInputText and parseOnlineDeviceSerials handle URLs, tokens, and emulator lists", () => {
    expect(escapeAdbInputText("http://127.0.0.1:43210/search?q=a b&c=1")).toBe(
      "http://127.0.0.1:43210/search\\?q=a%sb\\&c=1",
    );
    const devicesOutput = [
      "List of devices attached",
      "emulator-5554\tdevice",
      "emulator-5556\toffline",
      "R5CT123456A\tunauthorized",
      "R5CT999999B\tdevice",
      "",
    ].join("\n");
    expect(parseOnlineDeviceSerials(devicesOutput)).toEqual(["emulator-5554", "R5CT999999B"]);
  });

  test("waitForUiNode polls deterministically until predicate matches or throws with context", async () => {
    const targetNode: UiNode = {
      resourceId: "tab-btn-daily",
      text: "Daily",
      contentDesc: "Daily",
      className: "android.view.ViewGroup",
      packageName: "app.inkade.mobile",
      bounds: { left: 0, top: 2200, right: 200, bottom: 2350 },
      center: { x: 100, y: 2275 },
      clickable: true,
      checked: false,
      selected: false,
    };

    let calls = 0;
    const driver: UiAutomatorSource = {
      dumpUiNodes: () => {
        calls += 1;
        return calls < 3 ? [] : [targetNode];
      },
    };

    const matched = await waitForUiNode(driver, (n) => n.resourceId === "tab-btn-daily", {
      timeoutMs: 500,
      intervalMs: 10,
      label: "Daily tab",
    });
    expect(matched).toEqual(targetNode);
    expect(calls).toBe(3);

    const emptyDriver: UiAutomatorSource = { dumpUiNodes: () => [] };
    let caughtError: Error | null = null;
    try {
      await waitForUiNode(emptyDriver, (n) => n.resourceId === "missing", {
        timeoutMs: 40,
        intervalMs: 10,
        label: "Missing element",
      });
    } catch (error) {
      caughtError = error instanceof Error ? error : new Error(String(error));
    }
    expect(caughtError?.message).toContain("Missing element");
  });

  test("startAndSeedMobileSmokeServer boots ephemeral server, seeds multi-workspace fixtures, and cleans up", async () => {
    const smokeServer = await startAndSeedMobileSmokeServer();
    const { baseUrl, tempDir, seeded } = smokeServer;
    try {
      expect(smokeServer.port).toBeGreaterThan(0);
      expect(seeded.scopedToken.startsWith("ink_")).toBe(true);
      expect(seeded.secondWorkspaceId.startsWith("ws_")).toBe(true);

      const revRes = await fetch(
        `${baseUrl}/api/v1/documents/${encodeURIComponent(seeded.articleId)}/revisions`,
        { headers: { authorization: `Bearer ${seeded.scopedToken}` } },
      );
      expect(revRes.status).toBe(200);
      const revJson = (await revRes.json()) as { readonly revisions: readonly unknown[] };
      expect(revJson.revisions.length).toBeGreaterThanOrEqual(2);

      const wsRes = await fetch(`${baseUrl}/api/v1/workspaces`);
      expect(wsRes.status).toBe(200);
      const wsJson = (await wsRes.json()) as {
        readonly workspaces: ReadonlyArray<{ readonly workspaceId: string }>;
      };
      expect(wsJson.workspaces.some((w) => w.workspaceId === seeded.secondWorkspaceId)).toBe(true);
    } finally {
      await smokeServer.stop();
    }
    expect(existsSync(tempDir)).toBe(false);
  });
});
