import {
  auditReaderTouchTargets,
  detectFatalLogcatEntries,
  evaluateControlClearance,
  hasNodeId,
  matchesNodeLabel,
  type MobileDeviceActions,
  type UiNode,
} from "./mobile-android-adb.ts";
import {
  updateRemoteVerifyDocument,
  type IsolatedServerSession,
} from "./mobile-android-proxy.ts";

export interface ScenarioRunContext {
  readonly actions: MobileDeviceActions;
  readonly server: IsolatedServerSession;
  readonly artifactMatches: boolean;
  readonly runId: string;
  readonly stepTimeoutMs: number;
  readonly baselineAppLocales?: string | null | undefined;
  readonly restoreBaseline?: (() => void) | undefined;
  readonly assertWithinBudget?: (() => void) | undefined;
}

export interface ScenarioRunOutput {
  readonly control: boolean;
  readonly surface: string;
  readonly checks: Readonly<Record<string, boolean>>;
  readonly details: Readonly<Record<string, unknown>>;
}

const READER_TOP_CONTROL_IDS = [
  "doc-read-header",
  "doc-header-back-btn",
  "doc-header-find-btn",
  "doc-header-edit-btn",
  "doc-header-more-capsule-btn",
] as const;

const READER_BOTTOM_CONTROL_IDS = [
  "doc-reader-floating-bar",
  "doc-reader-toc-btn",
  "doc-reader-typography-btn",
  "doc-reader-relations-btn",
  "doc-header-more-btn",
] as const;

const READER_INTERACTIVE_TARGET_IDS = [
  "doc-header-back-btn",
  "doc-header-find-btn",
  "doc-header-edit-btn",
  "doc-header-more-capsule-btn",
  "doc-reader-toc-btn",
  "doc-reader-typography-btn",
  "doc-reader-relations-btn",
  "doc-header-more-btn",
] as const;

const READER_LANDSCAPE_CONTROL_IDS = [
  "doc-read-header",
  "doc-header-back-btn",
  "doc-header-find-btn",
  "doc-header-edit-btn",
  "doc-header-more-capsule-btn",
  "doc-reader-floating-bar",
] as const;

function hasAnyId(nodes: readonly UiNode[], ids: readonly string[]): boolean {
  return ids.some((id) => nodes.some((n) => hasNodeId(n, id)));
}

function findById(nodes: readonly UiNode[], id: string): UiNode | undefined {
  return nodes.find((n) => hasNodeId(n, id));
}

function dismissAutofillIfPresent(actions: MobileDeviceActions, nodes: readonly UiNode[]): void {
  const decline = nodes.find(
    (n) => hasNodeId(n, "autofill_save_no") || matchesNodeLabel(n, /^(Never|No thanks|Not now)$/i),
  );
  if (decline) {
    actions.tapNode(decline);
    return;
  }
  if (nodes.some((n) => hasNodeId(n, "autofill_save") || hasNodeId(n, "save_credential"))) {
    actions.pressKey("KEYCODE_BACK");
  }
}

/**
 * Ensures the app is authenticated against the isolated local-auto server via the real Connect UI.
 */
async function ensureConnectedToIsolatedServer(
  ctx: ScenarioRunContext,
): Promise<boolean> {
  const { actions, server, stepTimeoutMs } = ctx;
  const ready = await actions.waitForNode(
    (n) =>
      hasNodeId(n, "connect-auth-mode-segmented") ||
      hasNodeId(n, "tab-btn-daily") ||
      hasNodeId(n, "tab-btn-inbox") ||
      hasNodeId(n, "tab-btn-library") ||
      hasNodeId(n, "inbox-header") ||
      hasNodeId(n, "library-header") ||
      hasNodeId(n, "daily-header") ||
      hasNodeId(n, "doc-read-header") ||
      hasNodeId(n, "capture-content-input") ||
      hasNodeId(n, "settings-hub-screen"),
    { timeoutMs: stepTimeoutMs, label: "connect or authenticated screen" },
  );
  if (!ready) return false;
  if (!hasNodeId(ready, "connect-auth-mode-segmented")) return true;

  const localAutoBtn = await actions.waitForNode(
    (n) =>
      hasNodeId(n, "connect-auth-mode-local-auto") ||
      hasNodeId(n, "connect-auth-mode-segmented-local-auto") ||
      (n.clickable && matchesNodeLabel(n, /^(Local(\s+Auto)?)$/i)),
    { timeoutMs: stepTimeoutMs, label: "local-auto mode button" },
  );
  if (!localAutoBtn) return false;
  actions.tapNode(localAutoBtn);

  const nodesAfterMode = actions.dumpUiNodes();
  const urlInput =
    findById(nodesAfterMode, "connect-server-url-input") ??
    nodesAfterMode.find((n) => n.className === "android.widget.EditText");
  if (!urlInput) return false;
  actions.tapNode(urlInput);
  actions.typeText(server.baseUrl, true);
  actions.pressKey("KEYCODE_BACK");

  const connectBtn = await actions.waitForNode(
    (n) =>
      hasNodeId(n, "connect-submit-btn") ||
      (n.clickable && matchesNodeLabel(n, /Verify & Connect/i)),
    { timeoutMs: stepTimeoutMs, label: "connect submit button" },
  );
  if (!connectBtn) return false;
  actions.tapNode(connectBtn);

  const connected = await actions.waitForCondition(() => {
    const current = actions.dumpUiNodes();
    dismissAutofillIfPresent(actions, current);
    return hasAnyId(current, ["tab-btn-daily", "tab-btn-inbox", "tabs-capture-fab", "inbox-header"]);
  }, stepTimeoutMs);
  return connected;
}

async function navigateTabAndExpect(
  ctx: ScenarioRunContext,
  tabButtonId: string,
  expectedHeaderId: string,
): Promise<boolean> {
  const tabBtn = await ctx.actions.waitForNode((n) => hasNodeId(n, tabButtonId), {
    timeoutMs: ctx.stepTimeoutMs,
    label: tabButtonId,
  });
  if (!tabBtn) return false;
  ctx.actions.tapNode(tabBtn);
  const header = await ctx.actions.waitForNode((n) => hasNodeId(n, expectedHeaderId), {
    timeoutMs: ctx.stepTimeoutMs,
    label: expectedHeaderId,
  });
  return header !== null;
}

async function openAndCloseCapture(ctx: ScenarioRunContext): Promise<boolean> {
  const fab = await ctx.actions.waitForNode((n) => hasNodeId(n, "tabs-capture-fab"), {
    timeoutMs: ctx.stepTimeoutMs,
    label: "tabs-capture-fab",
  });
  if (!fab) return false;
  ctx.actions.tapNode(fab);
  const input = await ctx.actions.waitForNode((n) => hasNodeId(n, "capture-content-input"), {
    timeoutMs: ctx.stepTimeoutMs,
    label: "capture-content-input",
  });
  if (!input) return false;
  const cancelBtn = await ctx.actions.waitForNode((n) => hasNodeId(n, "capture-cancel-btn"), {
    timeoutMs: ctx.stepTimeoutMs,
    label: "capture-cancel-btn",
  });
  if (cancelBtn) ctx.actions.tapNode(cancelBtn);
  else ctx.actions.pressKey("KEYCODE_BACK");
  const backHeader = await ctx.actions.waitForNode(
    (n) => hasNodeId(n, "inbox-header") || hasNodeId(n, "library-header"),
    { timeoutMs: ctx.stepTimeoutMs, label: "tab after capture close" },
  );
  return backHeader !== null;
}

async function waitForActivityRecreated(
  ctx: ScenarioRunContext,
  previousInstance: string | null,
): Promise<{ readonly recreated: boolean; readonly nextInstance: string | null }> {
  let latest: string | null = previousInstance;
  const recreated = await ctx.actions.waitForCondition(() => {
    latest = ctx.actions.getMainActivityInstance();
    return Boolean(previousInstance && latest && latest !== previousInstance);
  }, ctx.stepTimeoutMs);
  return { recreated, nextInstance: latest };
}

async function runConfigCycleChecks(
  ctx: ScenarioRunContext,
  triggerChange: () => void,
): Promise<{
  readonly recreated: boolean;
  readonly retainsTab: boolean;
  readonly library: boolean;
  readonly capture: boolean;
  readonly inbox: boolean;
}> {
  const beforeInstance = ctx.actions.getMainActivityInstance();
  triggerChange();
  const { recreated } = await waitForActivityRecreated(ctx, beforeInstance);
  const inboxNode = await ctx.actions.waitForNode((n) => hasNodeId(n, "inbox-header"), {
    timeoutMs: ctx.stepTimeoutMs,
    label: "inbox-header after config change",
  });
  const retainsTab = inboxNode !== null;
  const library = await navigateTabAndExpect(ctx, "tab-btn-library", "library-header");
  const inboxAfterLib = await navigateTabAndExpect(ctx, "tab-btn-inbox", "inbox-header");
  const capture = await openAndCloseCapture(ctx);
  const inbox =
    inboxAfterLib &&
    (await ctx.actions.waitForNode((n) => hasNodeId(n, "inbox-header"), {
      timeoutMs: ctx.stepTimeoutMs,
      label: "inbox-header final",
    })) !== null;
  return { recreated, retainsTab, library, capture, inbox };
}

async function runDraftRecoveryCycle(
  ctx: ScenarioRunContext,
  draftMarker: string,
): Promise<{
  readonly draftActivityRecreated: boolean;
  readonly restoredModal: boolean;
  readonly draftRestored: boolean;
  readonly returnedToInbox: boolean;
  readonly noDismissedDraft: boolean;
}> {
  const fab = await ctx.actions.waitForNode((n) => hasNodeId(n, "tabs-capture-fab"), {
    timeoutMs: ctx.stepTimeoutMs,
    label: "tabs-capture-fab for draft",
  });
  if (!fab) {
    return {
      draftActivityRecreated: false,
      restoredModal: false,
      draftRestored: false,
      returnedToInbox: false,
      noDismissedDraft: false,
    };
  }
  ctx.actions.tapNode(fab);
  const input = await ctx.actions.waitForNode((n) => hasNodeId(n, "capture-content-input"), {
    timeoutMs: ctx.stepTimeoutMs,
    label: "capture-content-input for draft",
  });
  if (!input) {
    return {
      draftActivityRecreated: false,
      restoredModal: false,
      draftRestored: false,
      returnedToInbox: false,
      noDismissedDraft: false,
    };
  }
  ctx.actions.tapNode(input);
  ctx.actions.typeText(draftMarker, true);
  const beforeInstance = ctx.actions.getMainActivityInstance();
  ctx.actions.setFontScale("1.15");
  const { recreated: draftActivityRecreated } = await waitForActivityRecreated(ctx, beforeInstance);

  const restoredInput = await ctx.actions.waitForNode((n) => hasNodeId(n, "capture-content-input"), {
    timeoutMs: ctx.stepTimeoutMs,
    label: "restored capture modal",
  });
  const restoredModal = restoredInput !== null;
  const draftRestored = Boolean(restoredInput && restoredInput.text.includes(draftMarker));

  const cancelBtn = await ctx.actions.waitForNode((n) => hasNodeId(n, "capture-cancel-btn"), {
    timeoutMs: ctx.stepTimeoutMs,
    label: "capture-cancel-btn after restore",
  });
  if (cancelBtn) ctx.actions.tapNode(cancelBtn);
  else ctx.actions.pressKey("KEYCODE_BACK");
  const returnedToInbox =
    (await ctx.actions.waitForNode((n) => hasNodeId(n, "inbox-header"), {
      timeoutMs: ctx.stepTimeoutMs,
      label: "inbox after dismissing restored capture",
    })) !== null;

  let noDismissedDraft = false;
  const fabAgain = await ctx.actions.waitForNode((n) => hasNodeId(n, "tabs-capture-fab"), {
    timeoutMs: ctx.stepTimeoutMs,
    label: "tabs-capture-fab reopen",
  });
  if (fabAgain) {
    ctx.actions.tapNode(fabAgain);
    const reopenedInput = await ctx.actions.waitForNode((n) => hasNodeId(n, "capture-content-input"), {
      timeoutMs: ctx.stepTimeoutMs,
      label: "capture-content-input reopen",
    });
    if (reopenedInput) {
      noDismissedDraft = !reopenedInput.text.includes(draftMarker);
      const closeBtn = findById(ctx.actions.dumpUiNodes(), "capture-cancel-btn");
      if (closeBtn) ctx.actions.tapNode(closeBtn);
      else ctx.actions.pressKey("KEYCODE_BACK");
    }
  }
  return {
    draftActivityRecreated,
    restoredModal,
    draftRestored,
    returnedToInbox,
    noDismissedDraft,
  };
}

function recordScenarioError(errors: string[], stage: string, err: unknown): void {
  errors.push(`${stage}: ${err instanceof Error ? err.message : String(err)}`);
}

/**
 * Scenario `mobile-android-1` (#1, 26 required checks):
 * Recreates MainActivity across font scale, display density, locale, draft recovery, and cold start.
 */
export async function runMobileAndroid1Scenario(
  ctx: ScenarioRunContext,
): Promise<ScenarioRunOutput> {
  const { actions, artifactMatches, runId } = ctx;
  const errors: string[] = [];
  actions.clearLogcat();
  const checks: Record<string, boolean> = {
    artifactMatches,
    beforeInbox: false,
    fontActivityRecreated: false,
    fontRetainsTab: false,
    fontLibrary: false,
    fontCapture: false,
    fontInbox: false,
    densityActivityRecreated: false,
    densityRetainsTab: false,
    densityLibrary: false,
    densityCapture: false,
    densityInbox: false,
    localeActivityRecreated: false,
    localeRetainsTab: false,
    localeLibrary: false,
    localeCapture: false,
    localeInbox: false,
    draftActivityRecreated: false,
    restoredModal: false,
    draftRestored: false,
    returnedToInbox: false,
    noDismissedDraft: false,
    processRestart: false,
    coldLibrary: false,
    coldCapture: false,
    noFatals: false,
  };

  let control = artifactMatches;
  try {
    const connected = await ensureConnectedToIsolatedServer(ctx);
    control = artifactMatches && connected;
    checks.beforeInbox = connected && (await navigateTabAndExpect(ctx, "tab-btn-inbox", "inbox-header"));

    const fontRes = await runConfigCycleChecks(ctx, () => actions.setFontScale("1.3"));
    checks.fontActivityRecreated = fontRes.recreated;
    checks.fontRetainsTab = fontRes.retainsTab;
    checks.fontLibrary = fontRes.library;
    checks.fontCapture = fontRes.capture;
    checks.fontInbox = fontRes.inbox;

    const metrics = actions.getDisplayMetrics();
    const targetDpi = metrics && metrics.densityDpi <= 420 ? 480 : 360;
    const densityRes = await runConfigCycleChecks(ctx, () => actions.setDisplayDensity(targetDpi));
    checks.densityActivityRecreated = densityRes.recreated;
    checks.densityRetainsTab = densityRes.retainsTab;
    checks.densityLibrary = densityRes.library;
    checks.densityCapture = densityRes.capture;
    checks.densityInbox = densityRes.inbox;

    const targetLocale =
      ctx.baselineAppLocales && /\bzh\b/i.test(ctx.baselineAppLocales) ? "en-US" : "zh-CN";
    const localeRes = await runConfigCycleChecks(ctx, () => actions.setAppLocales(targetLocale));
    checks.localeActivityRecreated = localeRes.recreated;
    checks.localeRetainsTab = localeRes.retainsTab;
    checks.localeLibrary = localeRes.library;
    checks.localeCapture = localeRes.capture;
    checks.localeInbox = localeRes.inbox;

    const draftRes = await runDraftRecoveryCycle(ctx, `DraftMarker-${runId}`);
    checks.draftActivityRecreated = draftRes.draftActivityRecreated;
    checks.restoredModal = draftRes.restoredModal;
    checks.draftRestored = draftRes.draftRestored;
    checks.returnedToInbox = draftRes.returnedToInbox;
    checks.noDismissedDraft = draftRes.noDismissedDraft;

    const beforeRestartInstance = actions.getMainActivityInstance();
    actions.forceStopApp();
    actions.launchApp();
    const afterRestart = await waitForActivityRecreated(ctx, beforeRestartInstance);
    const tabsReady =
      (await actions.waitForNode(
        (n) => hasNodeId(n, "tab-btn-library") || hasNodeId(n, "tab-btn-inbox"),
        { timeoutMs: ctx.stepTimeoutMs, label: "tabs after cold restart" },
      )) !== null;
    checks.processRestart = afterRestart.recreated && tabsReady;
    checks.coldLibrary = await navigateTabAndExpect(ctx, "tab-btn-library", "library-header");
    checks.coldCapture = await openAndCloseCapture(ctx);
  } catch (err) {
    recordScenarioError(errors, "mobile-android-1", err);
  } finally {
    try {
      ctx.restoreBaseline?.();
    } catch (err) {
      recordScenarioError(errors, "restore-baseline", err);
    }
  }

  const fatals = detectFatalLogcatEntries(actions.readLogcat());
  checks.noFatals = fatals.length === 0;
  return {
    control,
    surface: "android-device",
    checks,
    details: { fatalCount: fatals.length, fatals: fatals.slice(0, 5), errors },
  };
}

/**
 * Scenario `mobile-android-3` (#2, 7 required checks):
 * Verifies single foreground SSE stream, live foreground update, background disconnect, and reconnect catch-up.
 */
export async function runMobileAndroid3Scenario(
  ctx: ScenarioRunContext,
): Promise<ScenarioRunOutput> {
  const { actions, server, artifactMatches, runId, stepTimeoutMs } = ctx;
  const errors: string[] = [];
  actions.clearLogcat();
  server.proxy.resetStats();

  const checks: Record<string, boolean> = {
    artifactMatches,
    sseConnected: false,
    remoteEditVisibleForeground: false,
    backgroundDisconnectsSse: false,
    reconnectCatchupApplied: false,
    noDuplicateSubscriptions: false,
    noFatals: false,
  };

  let control = artifactMatches;
  try {
    const connected = await ensureConnectedToIsolatedServer(ctx);
    control = artifactMatches && connected;

    checks.sseConnected = await actions.waitForCondition(
      () => server.proxy.getStats().activeConnections >= 1,
      stepTimeoutMs,
    );

    actions.openDeepLink(`inkade://doc/${encodeURIComponent(server.seeded.docId)}`);
    await actions.waitForNode((n) => hasNodeId(n, "doc-read-header"), {
      timeoutMs: stepTimeoutMs,
      label: "doc reader before foreground SSE edit",
    });

    const fgTitle = `SSE-FG-${runId}`;
    await updateRemoteVerifyDocument(server.baseUrl, server.seeded.docId, {
      title: fgTitle,
      contentMarkdown: `# ${fgTitle}\n\nForeground SSE verification payload.`,
    });
    const fgNode = await actions.waitForNode(
      (n) => n.text.includes(fgTitle) || n.contentDesc.includes(fgTitle),
      { timeoutMs: stepTimeoutMs, label: "foreground remote edit" },
    );
    checks.remoteEditVisibleForeground = fgNode !== null;

    actions.pressKey("KEYCODE_HOME");
    checks.backgroundDisconnectsSse = await actions.waitForCondition(
      () => server.proxy.getStats().activeConnections === 0,
      stepTimeoutMs,
    );

    const bgTitle = `SSE-BG-${runId}`;
    await updateRemoteVerifyDocument(server.baseUrl, server.seeded.docId, {
      title: bgTitle,
      contentMarkdown: `# ${bgTitle}\n\nReconnect catch-up verification payload.`,
    });

    actions.launchApp();
    const reconnected = await actions.waitForCondition(
      () => server.proxy.getStats().activeConnections >= 1,
      stepTimeoutMs,
    );
    const bgNode = await actions.waitForNode(
      (n) => n.text.includes(bgTitle) || n.contentDesc.includes(bgTitle),
      { timeoutMs: stepTimeoutMs, label: "reconnect catch-up edit" },
    );
    checks.reconnectCatchupApplied = reconnected && bgNode !== null;
  } catch (err) {
    recordScenarioError(errors, "mobile-android-3", err);
  }

  const stats = server.proxy.getStats();
  checks.noDuplicateSubscriptions =
    checks.sseConnected === true &&
    !stats.sawMultipleConcurrent &&
    stats.peakActiveConnections <= 1 &&
    stats.activeConnections <= 1;

  const fatals = detectFatalLogcatEntries(actions.readLogcat());
  checks.noFatals = fatals.length === 0;
  return {
    control,
    surface: "android-device",
    checks,
    details: { sseStats: stats, fatalCount: fatals.length, fatals: fatals.slice(0, 5), errors },
  };
}

/**
 * Scenario `mobile-android-2` (#14, 7 required checks):
 * Verifies tab root switches, detail back stack, modal close return, and cold deep-link parameters.
 */
export async function runMobileAndroid2Scenario(
  ctx: ScenarioRunContext,
): Promise<ScenarioRunOutput> {
  const { actions, server, artifactMatches, runId, stepTimeoutMs } = ctx;
  const errors: string[] = [];
  actions.clearLogcat();

  const checks: Record<string, boolean> = {
    artifactMatches,
    tabSwitchNoDuplicateStack: false,
    detailBackReturnsOriginTab: false,
    modalCloseReturnsSource: false,
    coldDeepLinkWithParams: false,
    coldDeepLinkBackNoLoop: false,
    noFatals: false,
  };

  let control = artifactMatches;
  let stackCount = 0;
  try {
    const connected = await ensureConnectedToIsolatedServer(ctx);
    control = artifactMatches && connected;

    if (!hasAnyId(actions.dumpUiNodes(), ["tab-btn-inbox"])) {
      actions.openDeepLink("inkade://inbox");
      await actions.waitForNode((n) => hasNodeId(n, "tab-btn-inbox"), {
        timeoutMs: stepTimeoutMs,
        label: "tab-btn-inbox before tab switch test",
      });
    }

    const toInbox = await navigateTabAndExpect(ctx, "tab-btn-inbox", "inbox-header");
    const toLibrary = await navigateTabAndExpect(ctx, "tab-btn-library", "library-header");
    const toDaily = await navigateTabAndExpect(ctx, "tab-btn-daily", "daily-header");
    const backToLibrary = await navigateTabAndExpect(ctx, "tab-btn-library", "library-header");
    stackCount = actions.countMainActivityStack();
    checks.tabSwitchNoDuplicateStack =
      toInbox && toLibrary && toDaily && backToLibrary && stackCount <= 1;

    const docRow = await actions.waitForNode(
      (n) => hasNodeId(n, `library-doc-row-${server.seeded.docId}`),
      { timeoutMs: stepTimeoutMs, label: "library doc row" },
    );
    if (docRow) {
      actions.tapNode(docRow);
      const readHeader = await actions.waitForNode((n) => hasNodeId(n, "doc-read-header"), {
        timeoutMs: stepTimeoutMs,
        label: "doc reader from library",
      });
      if (readHeader) {
        actions.pressKey("KEYCODE_BACK");
        checks.detailBackReturnsOriginTab =
          (await actions.waitForNode((n) => hasNodeId(n, "library-header"), {
            timeoutMs: stepTimeoutMs,
            label: "library header after back",
          })) !== null;
      }
    }

    const onInbox = await navigateTabAndExpect(ctx, "tab-btn-inbox", "inbox-header");
    if (onInbox) {
      const settingsBtn = await actions.waitForNode((n) => hasNodeId(n, "inbox-settings-btn"), {
        timeoutMs: stepTimeoutMs,
        label: "inbox-settings-btn",
      });
      if (settingsBtn) {
        actions.tapNode(settingsBtn);
        const settingsOpen = await actions.waitForNode((n) => hasNodeId(n, "settings-hub-screen"), {
          timeoutMs: stepTimeoutMs,
          label: "settings-hub-screen",
        });
        if (settingsOpen) {
          actions.pressKey("KEYCODE_BACK");
          const inboxAfterSettings = await actions.waitForNode((n) => hasNodeId(n, "inbox-header"), {
            timeoutMs: stepTimeoutMs,
            label: "inbox after settings back",
          });
          checks.modalCloseReturnsSource =
            inboxAfterSettings !== null && (await openAndCloseCapture(ctx));
        }
      }
    }

    const dlTitle = `DLTitle-${runId}`;
    const dlBody = `DLBody-${runId}`;
    actions.forceStopApp();
    actions.openDeepLink(
      `inkade://capture?target=inbox&title=${encodeURIComponent(dlTitle)}&text=${encodeURIComponent(dlBody)}`,
    );
    const dlNodesOk = await actions.waitForCondition(() => {
      const nodes = actions.dumpUiNodes();
      const titleNode = findById(nodes, "capture-inline-title-input");
      const bodyNode = findById(nodes, "capture-content-input");
      return Boolean(titleNode?.text.includes(dlTitle) && bodyNode?.text.includes(dlBody));
    }, stepTimeoutMs);
    checks.coldDeepLinkWithParams = dlNodesOk;

    if (dlNodesOk) {
      actions.pressKey("KEYCODE_BACK");
      const leftCapture = await actions.waitForCondition(() => {
        const nodes = actions.dumpUiNodes();
        return (
          !hasAnyId(nodes, ["capture-content-input"]) &&
          hasAnyId(nodes, ["inbox-header", "daily-header", "library-header"])
        );
      }, stepTimeoutMs);
      await actions.sleep(actions.pollIntervalMs);
      const stayedOut = !hasAnyId(actions.dumpUiNodes(), ["capture-content-input"]);
      checks.coldDeepLinkBackNoLoop = leftCapture && stayedOut;
    }
  } catch (err) {
    recordScenarioError(errors, "mobile-android-2", err);
  }

  const fatals = detectFatalLogcatEntries(actions.readLogcat());
  checks.noFatals = fatals.length === 0;
  return {
    control,
    surface: "android-device",
    checks,
    details: { stackCount, fatalCount: fatals.length, fatals: fatals.slice(0, 5), errors },
  };
}

/**
 * Scenario `mobile-android-4` (#19, 7 required checks):
 * Verifies portrait/landscape reader controls clear safe-area insets, targets meet 44dp, and taps work.
 */
export async function runMobileAndroid4Scenario(
  ctx: ScenarioRunContext,
): Promise<ScenarioRunOutput> {
  const { actions, server, artifactMatches, stepTimeoutMs } = ctx;
  const errors: string[] = [];
  actions.clearLogcat();

  const checks: Record<string, boolean> = {
    artifactMatches,
    portraitTopControlsClear: false,
    portraitBottomControlsClear: false,
    landscapeNotchControlsClear: false,
    readerTargetsMin44dp: false,
    controlsClickable: false,
    noFatals: false,
  };

  let control = artifactMatches;
  let targetMeasurements: readonly unknown[] = [];
  let topViolations: readonly string[] = [];
  let bottomViolations: readonly string[] = [];
  let landscapeViolations: readonly string[] = [];
  try {
    const connected = await ensureConnectedToIsolatedServer(ctx);
    control = artifactMatches && connected;

    actions.setPortraitRotation();
    actions.openDeepLink(`inkade://doc/${encodeURIComponent(server.seeded.docId)}`);
    const readerReady = await actions.waitForCondition(() => {
      const nodes = actions.dumpUiNodes();
      return hasAnyId(nodes, ["doc-read-header"]) && hasAnyId(nodes, ["doc-reader-floating-bar"]);
    }, stepTimeoutMs);

    if (readerReady) {
      const portraitMetrics = actions.getDisplayMetrics();
      const portraitNodes = actions.dumpUiNodes();
      if (portraitMetrics) {
        const topAudit = evaluateControlClearance(
          portraitNodes,
          READER_TOP_CONTROL_IDS,
          portraitMetrics,
          "top",
        );
        checks.portraitTopControlsClear = topAudit.ok;
        topViolations = [...topAudit.missingIds, ...topAudit.violations];

        const bottomAudit = evaluateControlClearance(
          portraitNodes,
          READER_BOTTOM_CONTROL_IDS,
          portraitMetrics,
          "bottom",
        );
        checks.portraitBottomControlsClear = bottomAudit.ok;
        bottomViolations = [...bottomAudit.missingIds, ...bottomAudit.violations];

        const targetAudit = auditReaderTouchTargets(
          portraitNodes,
          READER_INTERACTIVE_TARGET_IDS,
          portraitMetrics.densityDpi,
          44,
        );
        checks.readerTargetsMin44dp = targetAudit.ok;
        targetMeasurements = targetAudit.measurements;
      }

      const typographyBtn = findById(portraitNodes, "doc-reader-typography-btn");
      const findBtn = findById(portraitNodes, "doc-header-find-btn");
      let typographyClicked = false;
      let findClicked = false;
      if (typographyBtn) {
        actions.tapNode(typographyBtn);
        typographyClicked =
          (await actions.waitForNode(
            (n) => hasNodeId(n, "doc-typography-sheet") || matchesNodeLabel(n, /Typography|Text/i),
            { timeoutMs: stepTimeoutMs, label: "typography sheet" },
          )) !== null;
        actions.pressKey("KEYCODE_BACK");
      }
      if (findBtn) {
        actions.tapNode(findBtn);
        findClicked =
          (await actions.waitForNode(
            (n) => hasNodeId(n, "doc-in-note-find-bar") || n.className === "android.widget.EditText",
            { timeoutMs: stepTimeoutMs, label: "in-note find bar" },
          )) !== null;
        // Tap explicit close button so autoFocus IME never consumes a single KEYCODE_BACK and leaves
        // DocumentReaderFloatingBar unmounted before landscape clearance verification.
        const closeFindBtn = findById(actions.dumpUiNodes(), "doc-find-close-btn");
        if (closeFindBtn) {
          actions.tapNode(closeFindBtn);
        } else {
          actions.pressKey("KEYCODE_BACK");
        }
        const floatingRestored =
          (await actions.waitForNode((n) => hasNodeId(n, "doc-reader-floating-bar"), {
            timeoutMs: Math.min(stepTimeoutMs, 2_500),
            label: "reader floating bar after find close",
          })) !== null;
        if (!floatingRestored) {
          actions.pressKey("KEYCODE_BACK");
          await actions.waitForNode((n) => hasNodeId(n, "doc-reader-floating-bar"), {
            timeoutMs: Math.min(stepTimeoutMs, 2_500),
            label: "reader floating bar after second back",
          });
        }
      }
      checks.controlsClickable = typographyClicked && findClicked;

      actions.setLandscapeRotation();
      const rotated = await actions.waitForCondition(() => {
        const m = actions.getDisplayMetrics();
        return Boolean(m && m.width > m.height);
      }, stepTimeoutMs);
      if (rotated) {
        const landscapeMetrics = actions.getDisplayMetrics();
        const landscapeNodes = actions.dumpUiNodes();
        if (landscapeMetrics) {
          const landscapeAudit = evaluateControlClearance(
            landscapeNodes,
            READER_LANDSCAPE_CONTROL_IDS,
            landscapeMetrics,
            "landscape_safe",
          );
          checks.landscapeNotchControlsClear = landscapeAudit.ok;
          landscapeViolations = [...landscapeAudit.missingIds, ...landscapeAudit.violations];
        }
      }
    }
  } catch (err) {
    recordScenarioError(errors, "mobile-android-4", err);
  } finally {
    try {
      actions.setPortraitRotation();
    } catch (err) {
      recordScenarioError(errors, "restore-portrait", err);
    }
  }

  const fatals = detectFatalLogcatEntries(actions.readLogcat());
  checks.noFatals = fatals.length === 0;
  return {
    control,
    surface: "android-device",
    checks,
    details: {
      topViolations,
      bottomViolations,
      landscapeViolations,
      targetMeasurements,
      fatalCount: fatals.length,
      fatals: fatals.slice(0, 5),
      errors,
    },
  };
}
