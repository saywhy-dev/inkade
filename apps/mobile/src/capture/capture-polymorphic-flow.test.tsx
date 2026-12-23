import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asDocumentId, type DocumentId } from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import React from "react";
import { ensureRnModuleMocks, setExpoMediaMocksForTesting } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import { useAppStore } from "../store/app-store.ts";
import type { CaptureModalScreenProps } from "../../app/capture.tsx";

let CaptureModalScreen: React.ComponentType<CaptureModalScreenProps>;
let useDocumentDetailControllerHook: typeof import("../editor/useDocumentDetailController.ts").useDocumentDetailController;
let useOfflineVoiceQueueFlushHook: typeof import("./offline-voice-queue.ts").useOfflineVoiceQueueFlush;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  CaptureModalScreen = (await import("../../app/capture.tsx")).default;
  useDocumentDetailControllerHook = (
    await import("../editor/useDocumentDetailController.ts")
  ).useDocumentDetailController;
  useOfflineVoiceQueueFlushHook = (
    await import("./offline-voice-queue.ts")
  ).useOfflineVoiceQueueFlush;
});

afterEach(async () => {
  setExpoMediaMocksForTesting(null);
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
  useAppStore.setState({ toasts: [] });
});

async function renderCapture(
  options: Parameters<typeof renderMobileScreen>[1] = {},
): Promise<RenderedMobileScreen> {
  const screen = await renderMobileScreen(<CaptureModalScreen />, options);
  activeScreen = screen;
  await screen.waitFor(() => screen.queryByTestId("capture-content-input"));
  return screen;
}

async function selectMorph(screen: RenderedMobileScreen, mode: "task" | "article" | "outline"): Promise<void> {
  await screen.press(screen.getByTestId(`capture-morph-${mode}`));
  await screen.waitFor(
    () => screen.getByTestId(`capture-morph-${mode}`).getAttribute("aria-selected") === "true",
  );
}

function findDocumentUpsertKind(
  screen: RenderedMobileScreen,
): Promise<string | null> {
  return screen.outboxStore.listMutations().then((mutations) => {
    for (const mutation of mutations) {
      const op = mutation.op;
      if (op.op !== "object.upsert" || op.entityType !== "document") continue;
      return op.payload.kind ?? null;
    }
    return null;
  });
}

describe("polymorphic capture creates real article/outline documents and routes to edit", () => {
  test("长文 creates kind article and replaces the modal with /doc/[docId]?mode=edit", async () => {
    const screen = await renderCapture();
    await selectMorph(screen, "article");
    const contentInput = screen.getByTestId("capture-content-input") as HTMLTextAreaElement;
    await screen.changeText(contentInput, "Polymorphic article\n\nBody paragraph");

    await screen.press(screen.getByTestId("capture-submit-btn"));
    const routeCall = await screen.waitFor(() =>
      screen.routerCalls.find(
        (call) =>
          typeof call.target === "string" &&
          /^\/doc\/.+\?mode=edit$/.test(call.target),
      ),
    );

    expect(routeCall.method).toBe("replace");
    expect(await findDocumentUpsertKind(screen)).toBe("article");
    expect(screen.routerCalls.some((call) => call.method === "back")).toBe(false);
  });

  test("大纲 creates a standalone kind outline document with real outline nodes and edits persist across reload", async () => {
    type DocCtrl = ReturnType<typeof useDocumentDetailControllerHook>;
    let loadedCtrl: DocCtrl | null = null;
    let setPhaseRef: ((next: { readonly mode: "capture" } | { readonly mode: "doc"; readonly docId: DocumentId; readonly gen: number }) => void) | null = null;

    function OutlineEditProbe({ docId }: { readonly docId: DocumentId }): React.ReactElement {
      const ctrl = useDocumentDetailControllerHook(docId, "edit");
      loadedCtrl = ctrl;
      return React.createElement("div", { "data-testid": "outline-probe" });
    }

    function OutlineFlowHarness(): React.ReactElement {
      const [phase, setPhase] = React.useState<
        { readonly mode: "capture" } | { readonly mode: "doc"; readonly docId: DocumentId; readonly gen: number }
      >({ mode: "capture" });
      setPhaseRef = setPhase;
      if (phase.mode === "capture") return <CaptureModalScreen />;
      return <OutlineEditProbe key={`${phase.docId}:${phase.gen}`} docId={phase.docId} />;
    }

    const screen = await renderMobileScreen(<OutlineFlowHarness />);
    activeScreen = screen;
    await screen.waitFor(() => screen.queryByTestId("capture-content-input"));

    await selectMorph(screen, "outline");
    const contentInput = screen.getByTestId("capture-content-input") as HTMLTextAreaElement;
    await screen.changeText(contentInput, "Outline root\n  - Child");

    await screen.press(screen.getByTestId("capture-submit-btn"));
    const routeCall = await screen.waitFor(() =>
      screen.routerCalls.find(
        (call) =>
          typeof call.target === "string" &&
          /^\/doc\/.+\?mode=edit$/.test(call.target),
      ),
    );

    expect(await findDocumentUpsertKind(screen)).toBe("outline");
    const createdDocId = String(routeCall.target).replace(/^\/doc\//, "").replace(/\?.*$/, "");
    const docIdTyped = asDocumentId(createdDocId);

    // Verify outline.batch mutation & real outline_node entries exist in replicaStore
    const mutations = await screen.outboxStore.listMutations();
    const outlineBatchMut = mutations.find(
      (m) => m.op.op === "outline.batch" && m.op.entityId === createdDocId,
    );
    expect(outlineBatchMut).toBeTruthy();

    const seededNodes = await screen.replicaStore.listEntities("outline_node", {
      scopeRootType: "document",
      scopeRootId: createdDocId,
    });
    expect(seededNodes.length).toBe(2);
    expect(seededNodes.every((n) => !n.entityId.startsWith("nod_canvas_"))).toBe(true);

    // Load the created outline in useDocumentDetailController while create is still pending:
    // secondary remote queries stay gated, and local replica nodes still hydrate cleanly.
    const preDocReqCount = screen.requests.length;
    await React.act(async () => {
      setPhaseRef?.({ mode: "doc", docId: docIdTyped, gen: 1 });
      await Promise.resolve();
    });
    await screen.waitFor(() =>
      loadedCtrl?.outlineNodes && loadedCtrl.outlineNodes.length === 2 ? loadedCtrl : null,
    );
    const pendingCreateSecondaryReqs = screen.requests
      .slice(preDocReqCount)
      .filter(
        (r) =>
          r.path.includes(`/documents/${createdDocId}/nodes`) ||
          r.path.includes(`/documents/${createdDocId}/backlinks`) ||
          r.path.includes(`/documents/${createdDocId}/related`),
      );
    expect(pendingCreateSecondaryReqs).toHaveLength(0);
    const firstNode = loadedCtrl!.outlineNodes![0]!;
    expect(firstNode.id.startsWith("nod_canvas_")).toBe(false);
    expect(firstNode.contentMarkdown).toBe("Outline root");

    await React.act(async () => {
      await loadedCtrl!.handleOutlineBatch({
        documentId: createdDocId,
        operations: [
          {
            op: "update",
            nodeId: firstNode.id,
            contentMarkdown: "Outline root persisted",
          },
        ],
      });
      await Promise.resolve();
    });
    await screen.waitFor(async () => {
      const stored = await screen.replicaStore.getEntity("outline_node", firstNode.id);
      const data = stored?.data as { readonly contentMarkdown?: string } | undefined;
      return data?.contentMarkdown === "Outline root persisted" ? true : null;
    });

    // Reload in a fresh controller instance and verify edited node content survives
    loadedCtrl = null;
    screen.queryClient.removeQueries({ queryKey: inkadeQueryKeys.outlineNodes(docIdTyped) });
    await React.act(async () => {
      setPhaseRef?.({ mode: "doc", docId: docIdTyped, gen: 2 });
      await Promise.resolve();
    });
    const reloaded = await screen.waitFor(() =>
      loadedCtrl?.outlineNodes?.find((n) => n.id === firstNode.id) ?? null,
    );
    expect(reloaded.contentMarkdown).toBe("Outline root persisted");
  });
});

describe("polymorphic capture task mode uses local-first task creation", () => {
  test("任务 creates a first-class task with title/body split and dismisses capture", async () => {
    const screen = await renderCapture();
    await selectMorph(screen, "task");
    const contentInput = screen.getByTestId("capture-content-input") as HTMLTextAreaElement;
    await screen.changeText(contentInput, "Fix capture task\nSteps to reproduce");

    await screen.press(screen.getByTestId("capture-submit-btn"));
    const taskMutation = await screen.waitFor(async () => {
      const mutations = await screen.outboxStore.listMutations();
      return mutations.find(
        (mutation) =>
          mutation.op.op === "object.upsert" && mutation.op.entityType === "task",
      );
    });

    if (taskMutation.op.op !== "object.upsert" || taskMutation.op.entityType !== "task") {
      throw new Error("expected task upsert mutation");
    }
    expect(taskMutation.op.payload.title).toBe("Fix capture task");
    expect(taskMutation.op.payload.descriptionMarkdown).toBe("Steps to reproduce");
    await screen.waitFor(() => screen.routerCalls.find((call) => call.method === "back"));
  });

  test("offline task capture queues a local-first task mutation with offline queued toast and dismisses", async () => {
    const screen = await renderCapture({ isOnline: false });
    await selectMorph(screen, "task");
    const contentInput = screen.getByTestId("capture-content-input") as HTMLTextAreaElement;
    await screen.changeText(contentInput, "Offline capture task");

    await screen.press(screen.getByTestId("capture-submit-btn"));
    await screen.waitFor(() =>
      useAppStore
        .getState()
        .toasts.some((toast) => toast.message === enUS.mobile.offline.queuedWriteToast),
    );

    const mutations = await screen.outboxStore.listMutations();
    expect(
      mutations.some(
        (mutation) =>
          mutation.op.op === "object.upsert" &&
          mutation.op.entityType === "task" &&
          mutation.op.payload.title === "Offline capture task",
      ),
    ).toBe(true);
    await screen.waitFor(() => screen.routerCalls.find((call) => call.method === "back"));
  });

  test("EXT-41: title-only task bypasses empty-body gate in capture submit flow", async () => {
    const screen = await renderCapture({ routeParams: { target: "inbox" } });
    const titleInput = screen.getByTestId("capture-inline-title-input") as HTMLInputElement;
    await screen.changeText(titleInput, "Title-only remote task");
    await selectMorph(screen, "task");

    await screen.press(screen.getByTestId("capture-submit-btn"));
    const taskMutation = await screen.waitFor(async () => {
      const mutations = await screen.outboxStore.listMutations();
      return mutations.find(
        (mutation) =>
          mutation.op.op === "object.upsert" &&
          mutation.op.entityType === "task" &&
          mutation.op.payload.title === "Title-only remote task",
      );
    });

    expect(taskMutation.op.op).toBe("object.upsert");
    expect(
      useAppStore
        .getState()
        .toasts.some((toast) => toast.message === enUS.mobile.capture.emptyError),
    ).toBe(false);
    await screen.waitFor(() => screen.routerCalls.find((call) => call.method === "back"));
  });
});

describe("Capture default native media resolution, query invalidation & voice lifecycle", () => {
  test("default non-injected CaptureModalScreen reaches upload, import.commit, and ingestAudio.transcribe via Expo SDK 58 URIs and invalidates caches without duplicate voice writes", async () => {
    setExpoMediaMocksForTesting({
      pickedPhoto: {
        uri: "file:///mock-sandbox/cache/native-shot.png",
        fileName: "native-shot.png",
        width: 4032,
        height: 3024,
        fileSize: 4096,
      },
      pickedFile: {
        uri: "file:///mock-sandbox/cache/notes.md",
        name: "notes.md",
        mimeType: "text/markdown",
        size: 1024,
      },
      voiceSupported: true,
    });

    const screen = await renderCapture();
    const invalidatedKeys: string[] = [];
    const origInvalidate = screen.queryClient.invalidateQueries.bind(screen.queryClient);
    screen.queryClient.invalidateQueries = (filters) => {
      if (filters?.queryKey) invalidatedKeys.push(JSON.stringify(filters.queryKey));
      return origInvalidate(filters);
    };

    // 1. Photo uses Expo ImagePicker + ImageManipulator + File.upload -> POST /api/v1/attachments
    await screen.press(screen.getByTestId("capture-media-photo"));
    await screen.waitFor(() =>
      screen.requests.some((r) => r.method === "POST" && r.path === "/api/v1/attachments"),
    );

    // 2. File import uses Expo DocumentPicker + File.upload -> POST /api/v1/import/commit + invalidates documents/inbox
    await screen.press(screen.getByTestId("capture-media-file"));
    await screen.waitFor(() =>
      screen.requests.some((r) => r.method === "POST" && r.path === "/api/v1/import/commit"),
    );
    expect(invalidatedKeys.some((k) => k.includes('"documents"'))).toBe(true);
    expect(invalidatedKeys.some((k) => k.includes('"inbox-feed"'))).toBe(true);

    // Unmount and re-open clean capture composer for voice ingest (no pending attachments)
    await screen.unmount();
    activeScreen = null;
    const voiceScreen = await renderCapture();
    const voiceInvalidatedKeys: string[] = [];
    const origVoiceInvalidate = voiceScreen.queryClient.invalidateQueries.bind(
      voiceScreen.queryClient,
    );
    voiceScreen.queryClient.invalidateQueries = (filters) => {
      if (filters?.queryKey) voiceInvalidatedKeys.push(JSON.stringify(filters.queryKey));
      return origVoiceInvalidate(filters);
    };
    const contentInput = voiceScreen.getByTestId("capture-content-input") as HTMLTextAreaElement;

    // 3. Voice start + stop -> POST /api/v1/ingest/audio, invalidates daily/documents, no duplicate draft text or extra mutations
    await voiceScreen.press(voiceScreen.getByTestId("capture-media-voice"));
    await voiceScreen.waitFor(
      () => voiceScreen.getByTestId("capture-media-voice").getAttribute("aria-selected") === "true",
    );
    await voiceScreen.press(voiceScreen.getByTestId("capture-media-voice"));
    const audioReq = await voiceScreen.waitFor(() =>
      voiceScreen.requests.find((r) => r.method === "POST" && r.path === "/api/v1/ingest/audio"),
    );
    await voiceScreen.waitFor(() => voiceScreen.routerCalls.find((c) => c.method === "back"));

    const parsedVoiceOnly = readRecordedBody(audioReq.body);
    expect(parsedVoiceOnly.mode).not.toBe("merge_notes");
    expect(parsedVoiceOnly.userNotesMarkdown).toBeUndefined();
    expect(contentInput.value).toBe("");
    expect(voiceInvalidatedKeys.some((k) => k.includes('"daily"'))).toBe(true);
    expect(voiceInvalidatedKeys.some((k) => k.includes('"documents"'))).toBe(true);
    const postVoiceMutations = await voiceScreen.outboxStore.listMutations();
    expect(postVoiceMutations).toHaveLength(0);
  });

  test("unmounting CaptureModalScreen while voice recording is active cancels the native voice session", async () => {
    let cancelCount = 0;
    setExpoMediaMocksForTesting({
      voiceSupported: true,
      onStopRecording: () => {
        cancelCount += 1;
        return Promise.resolve(null);
      },
    });

    const screen = await renderCapture();
    await screen.press(screen.getByTestId("capture-media-voice"));
    await screen.waitFor(
      () => screen.getByTestId("capture-media-voice").getAttribute("aria-selected") === "true",
    );

    await screen.unmount();
    activeScreen = null;
    expect(cancelCount).toBe(1);
  });

  test("CaptureModalScreen template strip wires real handleSelectTemplate into composer draft", async () => {
    const screen = await renderCapture();
    const contentInput = screen.getByTestId("capture-content-input") as HTMLTextAreaElement;
    expect(contentInput.value).toBe("");

    await screen.press(screen.getByTestId("capture-template-meeting"));
    await screen.waitFor(() => contentInput.value.includes(enUS.mobile.capture.templateMeeting));
    expect(contentInput.value).toContain("## ");
  });

  test("unmounting CaptureModalScreen during in-flight voice transcription suppresses post-unmount toast and dismiss", async () => {
    let resolveStop!: (payload: { readonly uri: string; readonly byteSize: number } | null) => void;
    setExpoMediaMocksForTesting({
      voiceSupported: true,
      onStopRecording: () =>
        new Promise((resolve) => {
          resolveStop = resolve;
        }),
    });

    const screen = await renderCapture();
    await screen.press(screen.getByTestId("capture-media-voice"));
    await screen.waitFor(
      () => screen.getByTestId("capture-media-voice").getAttribute("aria-selected") === "true",
    );

    const voiceBtn = screen.getByTestId("capture-media-voice");
    await React.act(async () => {
      voiceBtn.click();
      await Promise.resolve();
    });
    await screen.unmount();
    activeScreen = null;
    useAppStore.setState({ toasts: [] });

    await React.act(async () => {
      resolveStop({
        uri: "file:///mock-sandbox/cache/voice-late.m4a",
        byteSize: 2048,
      });
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(screen.routerCalls.some((c) => c.method === "back" || c.method === "replace")).toBe(false);
    expect(useAppStore.getState().toasts).toHaveLength(0);
  });

  test("failed voice transcription wires toast retry action over the persisted asset and succeeds on retry", async () => {
    setExpoMediaMocksForTesting({
      voiceSupported: true,
    });

    const screen = await renderCapture();
    const baseFetch = globalThis.fetch;
    let audioAttempts = 0;
    globalThis.fetch = ((input, init) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (new URL(rawUrl).pathname === "/api/v1/ingest/audio") {
        audioAttempts += 1;
        if (audioAttempts === 1) {
          return Promise.resolve(new Response(JSON.stringify({ error: "temporary failure" }), { status: 500 }));
        }
      }
      return baseFetch(input, init);
    }) as typeof globalThis.fetch;

    try {
      await screen.press(screen.getByTestId("capture-media-voice"));
      await screen.waitFor(
        () => screen.getByTestId("capture-media-voice").getAttribute("aria-selected") === "true",
      );
      await screen.press(screen.getByTestId("capture-media-voice"));

      const retryBtn = await screen.waitFor(() => screen.queryByTestId("global-toast-action-btn"));
      expect(audioAttempts).toBe(1);
      expect(retryBtn.textContent).toContain(enUS.mobile.capture.voiceRetryTranscribe);
      expect(screen.routerCalls.some((c) => c.method === "back")).toBe(false);

      await screen.press(retryBtn);
      await screen.waitFor(() => (audioAttempts >= 2 ? true : null));
      await screen.waitFor(() => screen.routerCalls.find((c) => c.method === "back"));
    } finally {
      globalThis.fetch = baseFetch;
    }
  });

  test("offline voice recording starts without blocking, queues persisted audio, and auto-transcribes when back online", async () => {
    setExpoMediaMocksForTesting({
      voiceSupported: true,
    });

    const screen = await renderCapture({ isOnline: false });
    await screen.press(screen.getByTestId("capture-media-voice"));
    await screen.waitFor(
      () => screen.getByTestId("capture-media-voice").getAttribute("aria-selected") === "true",
    );
    await screen.press(screen.getByTestId("capture-media-voice"));

    await screen.waitFor(() =>
      useAppStore
        .getState()
        .toasts.some((toast) => toast.message === enUS.mobile.capture.voiceOfflineQueued),
    );
    expect(screen.requests.some((r) => r.path === "/api/v1/ingest/audio")).toBe(false);
    expect(screen.routerCalls.some((c) => c.method === "back")).toBe(false);

    await React.act(async () => {
      useAppStore.getState().setIsOnline(true);
      await Promise.resolve();
    });

    await screen.waitFor(() =>
      screen.requests.some((r) => r.method === "POST" && r.path === "/api/v1/ingest/audio"),
    );
    await screen.waitFor(() => screen.routerCalls.find((c) => c.method === "back"));
  });

function readRecordedBody(body: unknown): Record<string, unknown> {
  if (typeof body === "string") {
    return JSON.parse(body) as Record<string, unknown>;
  }
  if (body && typeof body === "object") {
    return body as Record<string, unknown>;
  }
  return {};
}

  test("draft notes + voice coexist submits mode: merge_notes with intact userNotesMarkdown skeleton and avoids duplicate note creation", async () => {
    setExpoMediaMocksForTesting({ voiceSupported: true });
    const screen = await renderCapture();
    const contentInput = screen.getByTestId("capture-content-input") as HTMLTextAreaElement;
    const skeleton = "- 议题一：Q3 路线图\n- 议题二：性能指标\n- 议题三：移动端发布";
    await screen.changeText(contentInput, skeleton);

    await screen.press(screen.getByTestId("capture-media-voice"));
    await screen.waitFor(
      () => screen.getByTestId("capture-media-voice").getAttribute("aria-selected") === "true",
    );
    expect(screen.getByTestId("capture-media-status").textContent).toContain(
      enUS.mobile.capture.voiceRecordingMerge,
    );

    await screen.press(screen.getByTestId("capture-media-voice"));
    const audioReq = await screen.waitFor(() =>
      screen.requests.find((r) => r.method === "POST" && r.path === "/api/v1/ingest/audio"),
    );
    await screen.waitFor(() => screen.routerCalls.find((c) => c.method === "back"));

    const parsedBody = readRecordedBody(audioReq.body);
    expect(parsedBody.mode).toBe("merge_notes");
    expect(parsedBody.target).toBe("clip");
    expect(parsedBody.userNotesMarkdown).toBe(skeleton);
    expect(
      useAppStore
        .getState()
        .toasts.some((toast) => toast.message === enUS.mobile.capture.voiceMergedToast),
    ).toBe(true);
    expect(await screen.outboxStore.listMutations()).toHaveLength(0);
  });

  test("offline draft notes + voice queues skeleton, merges edits on reconnect, and supports saving while offline for background flush", async () => {
    setExpoMediaMocksForTesting({ voiceSupported: true });

    // Scenario A: Stay on Capture screen offline, add a 4th bullet, then reconnect -> auto merge_notes
    const screen = await renderCapture({ isOnline: false });
    const contentInput = screen.getByTestId("capture-content-input") as HTMLTextAreaElement;
    await screen.changeText(contentInput, "- Point 1\n- Point 2\n- Point 3");

    await screen.press(screen.getByTestId("capture-media-voice"));
    await screen.waitFor(
      () => screen.getByTestId("capture-media-voice").getAttribute("aria-selected") === "true",
    );
    await screen.press(screen.getByTestId("capture-media-voice"));

    const queuedBanner = await screen.waitFor(() => screen.queryByTestId("capture-voice-queued-banner"));
    expect(queuedBanner.textContent).toContain(enUS.mobile.capture.voiceOfflineQueuedMerge);
    expect(screen.requests.some((r) => r.path === "/api/v1/ingest/audio")).toBe(false);

    await screen.changeText(contentInput, "- Point 1\n- Point 2\n- Point 3\n- Point 4");

    await React.act(async () => {
      useAppStore.getState().setIsOnline(true);
      await Promise.resolve();
    });

    const reconnectReq = await screen.waitFor(() =>
      screen.requests.find((r) => r.method === "POST" && r.path === "/api/v1/ingest/audio"),
    );
    await screen.waitFor(() => screen.routerCalls.find((c) => c.method === "back"));
    const parsedReconnect = readRecordedBody(reconnectReq.body);
    expect(parsedReconnect.mode).toBe("merge_notes");
    expect(parsedReconnect.target).toBe("clip");
    expect(parsedReconnect.userNotesMarkdown).toBe("- Point 1\n- Point 2\n- Point 3\n- Point 4");
    await screen.unmount();
    activeScreen = null;

    // Scenario B: Offline -> tap Save to dismiss Capture modal -> Root shell flushes with skeleton on reconnect
    let setModalOpen!: (open: boolean) => void;
    function BackgroundFlushHarness(): React.ReactElement {
      useOfflineVoiceQueueFlushHook();
      const [modalOpen, setOpen] = React.useState(true);
      setModalOpen = setOpen;
      return modalOpen ? <CaptureModalScreen /> : React.createElement("div", { "data-testid": "tabs-shell" });
    }
    const bgScreen = await renderMobileScreen(<BackgroundFlushHarness />, { isOnline: false });
    activeScreen = bgScreen;
    const bgInput = (await bgScreen.waitFor(() =>
      bgScreen.queryByTestId("capture-content-input"),
    )) as HTMLTextAreaElement;
    await bgScreen.changeText(bgInput, "- Meeting A\n- Meeting B\n- Meeting C");
    await bgScreen.press(bgScreen.getByTestId("capture-media-voice"));
    await bgScreen.waitFor(
      () => bgScreen.getByTestId("capture-media-voice").getAttribute("aria-selected") === "true",
    );
    await bgScreen.press(bgScreen.getByTestId("capture-media-voice"));
    await bgScreen.waitFor(() => bgScreen.queryByTestId("capture-voice-queued-banner"));

    await bgScreen.press(bgScreen.getByTestId("capture-submit-btn"));
    await bgScreen.waitFor(() => bgScreen.routerCalls.find((c) => c.method === "back"));
    await React.act(async () => {
      setModalOpen(false);
      await Promise.resolve();
    });
    await bgScreen.waitFor(() => bgScreen.queryByTestId("tabs-shell"));
    expect(bgScreen.requests.some((r) => r.path === "/api/v1/ingest/audio")).toBe(false);

    await React.act(async () => {
      useAppStore.getState().setIsOnline(true);
      await Promise.resolve();
    });
    const bgReq = await bgScreen.waitFor(() =>
      bgScreen.requests.find((r) => r.method === "POST" && r.path === "/api/v1/ingest/audio"),
    );
    const parsedBg = readRecordedBody(bgReq.body);
    expect(parsedBg.mode).toBe("merge_notes");
    expect(parsedBg.userNotesMarkdown).toBe("- Meeting A\n- Meeting B\n- Meeting C");
    expect(parsedBg.captureSource).toBe("mobile_voice");
    expect(parsedBg.captureClient).toBe("inkade-mobile/ios");
  });

  test("offline share-intent capture preserves controlled sourceMeta in SQLite outbox and replica", async () => {
    const screen = await renderCapture({
      isOnline: false,
      routeParams: {
        url: "https://inkade.app/mobile-share",
        text: "Shared mobile insight",
        title: "Shared Mobile Title",
      },
    });

    await screen.press(screen.getByTestId("capture-submit-btn"));
    const docMutation = await screen.waitFor(async () => {
      const mutations = await screen.outboxStore.listMutations();
      return mutations.find(
        (m) => m.op.op === "object.upsert" && m.op.entityType === "document",
      );
    });

    if (docMutation.op.op !== "object.upsert" || docMutation.op.entityType !== "document") {
      throw new Error("expected offline document upsert mutation");
    }
    expect(docMutation.op.payload.sourceUrl).toBe("https://inkade.app/mobile-share");
    expect(docMutation.op.payload.sourceMeta).toEqual({
      captureSource: "mobile_share",
      captureOriginUrl: "https://inkade.app/mobile-share",
      captureClient: "inkade-mobile/ios",
    });

    const replicaEntity = await screen.replicaStore.getEntity("document", docMutation.op.entityId);
    const replicaDoc = replicaEntity?.data as { readonly sourceMeta?: unknown; readonly sourceUrl?: unknown } | undefined;
    expect(replicaDoc?.sourceUrl).toBe("https://inkade.app/mobile-share");
    expect(replicaDoc?.sourceMeta).toEqual({
      captureSource: "mobile_share",
      captureOriginUrl: "https://inkade.app/mobile-share",
      captureClient: "inkade-mobile/ios",
    });
  });

  test("offline share-intent strips unsafe non-http(s) origin URLs while keeping mobile_share provenance", async () => {
    const screen = await renderCapture({
      isOnline: false,
      routeParams: {
        target: "inbox",
        url: "javascript:alert(1)",
        text: "Injected URL share",
      },
    });

    await screen.press(screen.getByTestId("capture-submit-btn"));
    const docMutation = await screen.waitFor(async () => {
      const mutations = await screen.outboxStore.listMutations();
      return mutations.find(
        (m) => m.op.op === "object.upsert" && m.op.entityType === "document",
      );
    });

    if (docMutation.op.op !== "object.upsert" || docMutation.op.entityType !== "document") {
      throw new Error("expected offline document upsert mutation");
    }
    expect(docMutation.op.payload.sourceUrl).toBeUndefined();
    expect(docMutation.op.payload.sourceMeta).toEqual({
      captureSource: "mobile_share",
      captureClient: "inkade-mobile/ios",
    });
  });

  test("discarding a queued offline voice capture clears the banner and skips upload on reconnect", async () => {
    setExpoMediaMocksForTesting({ voiceSupported: true });
    const screen = await renderCapture({ isOnline: false });
    const contentInput = screen.getByTestId("capture-content-input") as HTMLTextAreaElement;
    await screen.changeText(contentInput, "- Keep draft only");

    await screen.press(screen.getByTestId("capture-media-voice"));
    await screen.waitFor(
      () => screen.getByTestId("capture-media-voice").getAttribute("aria-selected") === "true",
    );
    await screen.press(screen.getByTestId("capture-media-voice"));
    await screen.waitFor(() => screen.queryByTestId("capture-voice-queued-banner"));

    await screen.press(screen.getByTestId("capture-voice-queued-discard"));
    await screen.waitFor(() => screen.queryByTestId("capture-voice-queued-banner") === null);

    await React.act(async () => {
      useAppStore.getState().setIsOnline(true);
      await Promise.resolve();
    });
    await React.act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.requests.some((r) => r.path === "/api/v1/ingest/audio")).toBe(false);
  });
});
