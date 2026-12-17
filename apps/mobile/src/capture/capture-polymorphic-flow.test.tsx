import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asDocumentId, type DocumentId } from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import React from "react";
import { ensureRnModuleMocks, setInkadeMediaNativeMockModule } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import { useAppStore } from "../store/app-store.ts";
import type { CaptureModalScreenProps } from "../../app/capture.tsx";

let CaptureModalScreen: React.ComponentType<CaptureModalScreenProps>;
let useDocumentDetailControllerHook: typeof import("../editor/useDocumentDetailController.ts").useDocumentDetailController;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  CaptureModalScreen = (await import("../../app/capture.tsx")).default;
  useDocumentDetailControllerHook = (
    await import("../editor/useDocumentDetailController.ts")
  ).useDocumentDetailController;
});

afterEach(async () => {
  setInkadeMediaNativeMockModule(null);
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
      loadedCtrl!.handleOutlineBatch({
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
});

describe("Capture default native media resolution, query invalidation & voice lifecycle", () => {
  test("default non-injected CaptureModalScreen reaches upload, import.commit, and ingestAudio.transcribe and invalidates caches without duplicate voice writes", async () => {
    setInkadeMediaNativeMockModule({
      isPhotoPickerSupported: true,
      isFilePickerSupported: true,
      isVoiceRecorderSupported: true,
      pickPhotoAsync: () =>
        Promise.resolve({
          filename: "native-shot.png",
          mimeType: "image/png",
          dataBase64: "AQIDBA==",
        }),
      pickFileAsync: () =>
        Promise.resolve({
          filename: "notes.md",
          mimeType: "text/markdown",
          dataBase64: "IyBOb3Rlcw==",
        }),
      startVoiceRecordingAsync: () => Promise.resolve(true),
      stopVoiceRecordingAsync: () =>
        Promise.resolve({
          filename: "voice.m4a",
          mimeType: "audio/mp4",
          dataBase64: "BQYHCA==",
        }),
      cancelVoiceRecordingAsync: () => Promise.resolve(),
    });

    const screen = await renderCapture();
    const invalidatedKeys: string[] = [];
    const origInvalidate = screen.queryClient.invalidateQueries.bind(screen.queryClient);
    screen.queryClient.invalidateQueries = (filters) => {
      if (filters?.queryKey) invalidatedKeys.push(JSON.stringify(filters.queryKey));
      return origInvalidate(filters);
    };

    // 1. Photo uses default InkadeMediaModule -> POST /api/v1/attachments
    await screen.press(screen.getByTestId("capture-media-photo"));
    await screen.waitFor(() =>
      screen.requests.some((r) => r.method === "POST" && r.path === "/api/v1/attachments"),
    );

    // 2. File import uses default InkadeMediaModule -> POST /api/v1/import/commit + invalidates documents/inbox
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
    await voiceScreen.waitFor(() =>
      voiceScreen.requests.some((r) => r.method === "POST" && r.path === "/api/v1/ingest/audio"),
    );
    await voiceScreen.waitFor(() => voiceScreen.routerCalls.find((c) => c.method === "back"));

    expect(contentInput.value).toBe("");
    expect(voiceInvalidatedKeys.some((k) => k.includes('"daily"'))).toBe(true);
    expect(voiceInvalidatedKeys.some((k) => k.includes('"documents"'))).toBe(true);
    const postVoiceMutations = await voiceScreen.outboxStore.listMutations();
    expect(postVoiceMutations).toHaveLength(0);
  });

  test("unmounting CaptureModalScreen while voice recording is active cancels the native voice session", async () => {
    let cancelCount = 0;
    setInkadeMediaNativeMockModule({
      isPhotoPickerSupported: false,
      isFilePickerSupported: false,
      isVoiceRecorderSupported: true,
      startVoiceRecordingAsync: () => Promise.resolve(true),
      stopVoiceRecordingAsync: () => Promise.resolve(null),
      cancelVoiceRecordingAsync: () => {
        cancelCount += 1;
        return Promise.resolve();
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
    let resolveStop!: (payload: { filename: string; mimeType: string; dataBase64: string } | null) => void;
    setInkadeMediaNativeMockModule({
      isPhotoPickerSupported: false,
      isFilePickerSupported: false,
      isVoiceRecorderSupported: true,
      startVoiceRecordingAsync: () => Promise.resolve(true),
      stopVoiceRecordingAsync: () =>
        new Promise((resolve) => {
          resolveStop = resolve;
        }),
      cancelVoiceRecordingAsync: () => Promise.resolve(),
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
        filename: "voice-late.m4a",
        mimeType: "audio/mp4",
        dataBase64: "BQYHCA==",
      });
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(screen.routerCalls.some((c) => c.method === "back" || c.method === "replace")).toBe(false);
    expect(useAppStore.getState().toasts).toHaveLength(0);
  });
});
