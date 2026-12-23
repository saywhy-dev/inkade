import { beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  type DocumentKind,
  type IngestClipUrlInput,
  type SpaceId,
} from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import { InkadeClient } from "@inkade/sdk";
import type { LocalFirstCreateDocumentInput, LocalFirstCreateTaskInput } from "@inkade/client-runtime";
import type { useAppStore } from "../store/app-store.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import type { CaptureDocumentToastKey } from "./capture-submit-executors.ts";

let executeClipCapture: typeof import("./capture-submit-executors.ts").executeClipCapture;
let executeDocumentCapture: typeof import("./capture-submit-executors.ts").executeDocumentCapture;
let executeInboxCapture: typeof import("./capture-submit-executors.ts").executeInboxCapture;
let executeTaskCapture: typeof import("./capture-submit-executors.ts").executeTaskCapture;
let resolveTaskCaptureFields: typeof import("./capture-submit-executors.ts").resolveTaskCaptureFields;

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({
    executeClipCapture,
    executeDocumentCapture,
    executeInboxCapture,
    executeTaskCapture,
    resolveTaskCaptureFields,
  } = await import("./capture-submit-executors.ts"));
});

type ShowToastInput = Parameters<ReturnType<typeof useAppStore.getState>["showToast"]>[0];

interface RecordedToast {
  readonly message: string;
  readonly tone: string;
}

function createToastSpy(): {
  readonly showToast: (input: ShowToastInput) => string;
  readonly toasts: readonly RecordedToast[];
} {
  const toasts: RecordedToast[] = [];
  return {
    showToast: (input) => {
      toasts.push({ message: input.message, tone: input.tone });
      return `toast_${toasts.length}`;
    },
    toasts,
  };
}

function createClient(): InkadeClient {
  return new InkadeClient({
    baseUrl: "https://mock.inkade.test",
    token: "tok_capture_test",
    fetch: () =>
      Promise.resolve(
        new Response(JSON.stringify({ spaces: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
  });
}

function documentContext(options: {
  readonly kind: DocumentKind;
  readonly toastKey: CaptureDocumentToastKey;
  readonly content?: string;
  readonly title?: string;
  readonly isOnline?: boolean;
  readonly defaultSpaceId?: SpaceId | undefined;
  readonly toasts: ReturnType<typeof createToastSpy>;
  readonly created: LocalFirstCreateDocumentInput[];
}): Parameters<typeof executeDocumentCapture>[0] {
  return {
    kind: options.kind,
    toastKey: options.toastKey,
    cleanContent: options.content ?? "Captured body",
    rawTitle: options.title ?? "",
    tags: ["capture"],
    defaultSpaceId: options.defaultSpaceId ?? asSpaceId("spc_inbox"),
    client: null,
    isOnline: options.isOnline ?? true,
    showToast: options.toasts.showToast,
    t: inkadeT,
    createDocument: (vars) => {
      options.created.push(vars);
      return Promise.resolve({ document: { id: asDocumentId(`doc_${options.created.length}`) } });
    },
  };
}

describe("capture submit executors keep polymorphic document kinds", () => {
  test("creates article and outline documents with their own kinds instead of clip", async () => {
    const toasts = createToastSpy();
    const created: LocalFirstCreateDocumentInput[] = [];

    const article = await executeDocumentCapture(
      documentContext({
        kind: "article",
        toastKey: "mobile.capture.createdArticleToast",
        content: "Article first line\n\nArticle body",
        toasts,
        created,
      }),
    );
    const outline = await executeDocumentCapture(
      documentContext({
        kind: "outline",
        toastKey: "mobile.capture.createdOutlineToast",
        content: "Outline body",
        toasts,
        created,
      }),
    );

    expect(article).toEqual({ ok: true, documentId: asDocumentId("doc_1") });
    expect(outline).toEqual({ ok: true, documentId: asDocumentId("doc_2") });
    expect(created.map((item) => item.kind)).toEqual(["article", "outline"]);
    expect(created.some((item) => item.kind === "clip")).toBe(false);
    expect(created[0]?.title).toBe("Article first line");
    expect(created[0]?.contentMarkdown).toBe("Article first line\n\nArticle body");
    expect(toasts.toasts.map((item) => item.message)).toEqual([
      inkadeT("mobile.capture.createdArticleToast"),
      inkadeT("mobile.capture.createdOutlineToast"),
    ]);
  });

  test("empty article captures warn and never create a clip fallback", async () => {
    const toasts = createToastSpy();
    const created: LocalFirstCreateDocumentInput[] = [];

    const result = await executeDocumentCapture(
      documentContext({
        kind: "article",
        toastKey: "mobile.capture.createdArticleToast",
        content: "   ",
        toasts,
        created,
      }),
    );

    expect(result).toEqual({ ok: false });
    expect(created).toHaveLength(0);
    expect(toasts.toasts[0]).toEqual({
      message: inkadeT("mobile.capture.emptyError"),
      tone: "warning",
    });
  });

  test("inbox semantics still persist clip documents with their source URL and controlled sourceMeta", async () => {
    const toasts = createToastSpy();
    const created: LocalFirstCreateDocumentInput[] = [];

    const ok = await executeInboxCapture({
      cleanContent: "Shared text",
      cleanUrl: "https://inkade.app/docs",
      rawTitle: "Shared title",
      tags: ["share"],
      isShareCapture: true,
      defaultSpaceId: asSpaceId("spc_inbox"),
      client: null,
      isOnline: true,
      showToast: toasts.showToast,
      t: inkadeT,
      createDocument: (vars) => {
        created.push(vars);
        return Promise.resolve({ document: { id: asDocumentId("doc_inbox_1") } });
      },
    });

    expect(ok).toBe(true);
    expect(created[0]?.kind).toBe("clip");
    expect(created[0]?.sourceUrl).toBe("https://inkade.app/docs");
    expect(created[0]?.sourceMeta).toEqual({
      captureSource: "mobile_share",
      captureOriginUrl: "https://inkade.app/docs",
      captureClient: "inkade-mobile/ios",
    });
    expect(toasts.toasts[0]?.message).toBe(inkadeT("mobile.capture.savedInboxToast"));
  });

  test("omits unsafe origin URLs, sets mobile_photo for photo attachments, and rejects invalid controlled sourceMeta", async () => {
    const toasts = createToastSpy();
    const created: LocalFirstCreateDocumentInput[] = [];

    const okUnsafe = await executeInboxCapture({
      cleanContent: "Shared body without safe link",
      cleanUrl: "javascript:alert(1)",
      rawTitle: "",
      tags: [],
      isShareCapture: true,
      defaultSpaceId: asSpaceId("spc_inbox"),
      client: null,
      isOnline: false,
      showToast: toasts.showToast,
      t: inkadeT,
      createDocument: (vars) => {
        created.push(vars);
        return Promise.resolve({ document: { id: asDocumentId("doc_unsafe_1") } });
      },
    });

    expect(okUnsafe).toBe(true);
    expect(created[0]?.sourceUrl).toBeUndefined();
    expect(created[0]?.sourceMeta).toEqual({
      captureSource: "mobile_share",
      captureClient: "inkade-mobile/ios",
    });

    const photoOutcome = await executeDocumentCapture({
      ...documentContext({
        kind: "clip",
        toastKey: "mobile.capture.savedInboxToast",
        content: "Photo capture notes",
        toasts,
        created,
      }),
      sourceUrl: "https://inkade.app/should-not-attach-origin-to-photo",
      hasPhotoAttachments: true,
    });
    expect(photoOutcome.ok).toBe(true);
    expect(created[1]?.sourceMeta).toEqual({
      captureSource: "mobile_photo",
      captureClient: "inkade-mobile/ios",
    });

    let threwInvalidMeta = false;
    try {
      await executeDocumentCapture({
        ...documentContext({
          kind: "clip",
          toastKey: "mobile.capture.savedInboxToast",
          toasts,
          created,
        }),
        sourceMeta: { captureSource: "unknown_uncontrolled_source" },
      });
    } catch {
      threwInvalidMeta = true;
    }
    expect(threwInvalidMeta).toBe(true);
  });
});

describe("capture task executor validates content, offline state, and title/body split", () => {
  test("splits the first line into a first-class task title and keeps the rest as description", () => {
    expect(resolveTaskCaptureFields("", "Fix login\nSteps to reproduce\n- tap")).toEqual({
      title: "Fix login",
      descriptionMarkdown: "Steps to reproduce\n- tap",
    });
    expect(resolveTaskCaptureFields("", "- [ ] Ship docs")).toEqual({
      title: "Ship docs",
      descriptionMarkdown: "",
    });
    expect(resolveTaskCaptureFields("Explicit title", "Body line")).toEqual({
      title: "Explicit title",
      descriptionMarkdown: "Body line",
    });
  });

  test("creates tasks through the local-first task mutation with tags and parsed fields", async () => {
    const toasts = createToastSpy();
    const created: LocalFirstCreateTaskInput[] = [];

    const result = await executeTaskCapture({
      cleanContent: "Fix login\nSteps to reproduce",
      rawTitle: "",
      tags: ["capture", "bug"],
      defaultSpaceId: asSpaceId("spc_tasks"),
      client: createClient(),
      isOnline: true,
      showToast: toasts.showToast,
      t: inkadeT,
      createTask: (vars) => {
        created.push(vars);
        return Promise.resolve({ task: { id: asTaskId("tsk_capture_1") } });
      },
    });

    expect(result).toEqual({ ok: true, taskId: asTaskId("tsk_capture_1") });
    expect(created).toHaveLength(1);
    expect(created[0]?.input).toMatchObject({
      spaceId: "spc_tasks",
      title: "Fix login",
      descriptionMarkdown: "Steps to reproduce",
      tags: ["capture", "bug"],
      parseQuickSyntax: false,
    });
    expect(toasts.toasts[0]?.message).toBe(inkadeT("mobile.capture.createdTaskToast"));
  });

  test("empty and bare checklist marker task captures warn without creating anything, while offline tasks queue locally", async () => {
    const emptyToasts = createToastSpy();
    const bareMarkerToasts = createToastSpy();
    const offlineToasts = createToastSpy();
    const created: LocalFirstCreateTaskInput[] = [];
    const base = {
      rawTitle: "",
      tags: [],
      defaultSpaceId: asSpaceId("spc_tasks"),
      client: createClient(),
      showToast: emptyToasts.showToast,
      t: inkadeT,
      createTask: (vars: LocalFirstCreateTaskInput) => {
        created.push(vars);
        return Promise.resolve({ task: { id: asTaskId(`tsk_created_${created.length}`) } });
      },
    } as const;

    const empty = await executeTaskCapture({ ...base, cleanContent: "  ", isOnline: true });
    const bareChecklist = await executeTaskCapture({
      ...base,
      cleanContent: "- [ ]   ",
      isOnline: true,
      showToast: bareMarkerToasts.showToast,
    });
    const bareHeading = await executeTaskCapture({
      ...base,
      cleanContent: "##   ",
      isOnline: true,
      showToast: bareMarkerToasts.showToast,
    });
    const offline = await executeTaskCapture({
      ...base,
      cleanContent: "Offline task",
      isOnline: false,
      client: null,
      defaultSpaceId: undefined,
      showToast: offlineToasts.showToast,
    });

    expect(empty).toEqual({ ok: false });
    expect(bareChecklist).toEqual({ ok: false });
    expect(bareHeading).toEqual({ ok: false });
    expect(offline).toEqual({ ok: true, taskId: asTaskId("tsk_created_1") });
    expect(created).toHaveLength(1);
    expect(created[0]?.input).toMatchObject({
      spaceId: "spc_inbox",
      title: "Offline task",
    });
    expect(emptyToasts.toasts[0]).toEqual({
      message: inkadeT("mobile.capture.emptyError"),
      tone: "warning",
    });
    expect(bareMarkerToasts.toasts[0]).toEqual({
      message: inkadeT("mobile.capture.emptyError"),
      tone: "warning",
    });
    expect(offlineToasts.toasts[0]).toEqual({
      message: inkadeT("mobile.offline.queuedWriteToast"),
      tone: "warning",
    });
  });

  test("EXT-41: allows title-only task creation when cleanContent is empty", async () => {
    const toasts = createToastSpy();
    const created: LocalFirstCreateTaskInput[] = [];

    const result = await executeTaskCapture({
      cleanContent: "   ",
      rawTitle: "Buy milk",
      tags: ["errand"],
      defaultSpaceId: asSpaceId("spc_tasks"),
      client: createClient(),
      isOnline: true,
      showToast: toasts.showToast,
      t: inkadeT,
      createTask: (vars) => {
        created.push(vars);
        return Promise.resolve({ task: { id: asTaskId("tsk_title_only_1") } });
      },
    });

    expect(result).toEqual({ ok: true, taskId: asTaskId("tsk_title_only_1") });
    expect(created).toHaveLength(1);
    expect(created[0]?.input).toMatchObject({
      spaceId: "spc_tasks",
      title: "Buy milk",
      descriptionMarkdown: "",
      tags: ["errand"],
      parseQuickSyntax: false,
    });
  });
});

describe("capture URL clip executor keeps strict URL/offline guards", () => {
  test("invalid URLs warn and never call ingest", async () => {
    const toasts = createToastSpy();
    let ingested = 0;

    const ok = await executeClipCapture({
      cleanUrl: "javascript:alert(1)",
      rawTitle: "",
      tags: [],
      spaceId: asSpaceId("spc_inbox"),
      client: createClient(),
      isOnline: true,
      hapticsEnabled: false,
      showToast: toasts.showToast,
      t: inkadeT,
      ingestUrl: () => {
        ingested += 1;
        return Promise.resolve({ document: { title: "nope" }, mirroredImages: 0 });
      },
    });

    expect(ok).toBe(false);
    expect(ingested).toBe(0);
    expect(toasts.toasts[0]).toEqual({
      message: inkadeT("mobile.capture.emptyError"),
      tone: "warning",
    });
  });

  test("offline URL clips warn and never call ingest", async () => {
    const toasts = createToastSpy();
    let ingested = 0;

    const ok = await executeClipCapture({
      cleanUrl: "https://inkade.app",
      rawTitle: "",
      tags: [],
      spaceId: undefined,
      client: createClient(),
      isOnline: false,
      hapticsEnabled: false,
      showToast: toasts.showToast,
      t: inkadeT,
      ingestUrl: () => {
        ingested += 1;
        return Promise.resolve({ document: { title: "nope" }, mirroredImages: 0 });
      },
    });

    expect(ok).toBe(false);
    expect(ingested).toBe(0);
    expect(toasts.toasts[0]).toEqual({
      message: inkadeT("mobile.offline.bannerOffline"),
      tone: "warning",
    });
  });

  test("valid online URL clips write controlled captureSource, captureOriginUrl, and captureClient", async () => {
    const toasts = createToastSpy();
    const ingested: IngestClipUrlInput[] = [];

    const ok = await executeClipCapture({
      cleanUrl: "https://inkade.app/blog",
      rawTitle: "Inkade Blog",
      tags: ["reading"],
      spaceId: asSpaceId("spc_inbox"),
      isShareCapture: true,
      client: createClient(),
      isOnline: true,
      hapticsEnabled: false,
      showToast: toasts.showToast,
      t: inkadeT,
      ingestUrl: (input) => {
        ingested.push(input);
        return Promise.resolve({ document: { title: "Inkade Blog" }, mirroredImages: 0 });
      },
    });

    expect(ok).toBe(true);
    expect(ingested).toHaveLength(1);
    expect(ingested[0]).toMatchObject({
      url: "https://inkade.app/blog",
      captureSource: "mobile_share",
      captureOriginUrl: "https://inkade.app/blog",
      captureClient: "inkade-mobile/ios",
    });
  });
});
