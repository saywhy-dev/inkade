import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asSpaceId,
  clipperTemplateSchema,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncPushRequest,
} from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import { jsonResponse, makeSampleArticle } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { saveClipperSettingsForTests } from "../test-helpers/seed-connection.ts";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { saveStoredClipperTemplates } from "../shared/storage/templates.ts";
import { flushOfflineQueue } from "../core/offline-queue.ts";
import { handleClipPageAction } from "./handlers/clip-actions.ts";
import {
  awaitTrackedBackgroundTasks,
  handleBadgeRestoreAlarm,
  setTransientBadge,
  trackBackgroundTask,
} from "./utils.ts";

const SAMPLE_ARTICLE = makeSampleArticle({
  url: "https://example.com/actions",
  title: "Actions Spec Article",
  markdown: "# Actions Spec Article\n\nBody text",
  htmlSnapshot: "",
  imageUrls: [],
});

function makeDocEntity(id: string, payload: Record<string, unknown>) {
  return {
    id,
    workspaceId: "ws_1",
    spaceId: payload.spaceId ?? "spc_inbox",
    kind: "clip",
    title: payload.title ?? "",
    slug: id,
    dailyDate: null,
    contentMarkdown: payload.contentMarkdown ?? "",
    contentText: payload.contentMarkdown ?? "",
    excerpt: "",
    tags: payload.tags ?? [],
    sourceUrl: payload.sourceUrl ?? SAMPLE_ARTICLE.url,
    sourceMeta: payload.sourceMeta ?? {},
    properties: payload.properties ?? null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

describe("Wave 2 background remediation", () => {
  let webExt: InstalledWebExtMock;
  let prevFetch: typeof globalThis.fetch;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    prevFetch = globalThis.fetch;
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve(undefined),
      tabsSendMessage: (_tabId, msg) => {
        if ((msg as { type?: string }).type === "INKADE_EXTRACT_BUNDLE") {
          return Promise.resolve({ article: SAMPLE_ARTICLE, selection: null });
        }
        return Promise.resolve({ ok: true });
      },
    });
  });

  afterEach(() => {
    globalThis.fetch = prevFetch;
    webExt.restore();
    initInkadeI18n("zh-CN");
  });

  test("trackBackgroundTask drains spawned tasks and alarms replace the raw badge timeout", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    trackBackgroundTask(pending);
    let drained = false;
    const waiting = awaitTrackedBackgroundTasks().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    finish();
    await waiting;
    expect(drained).toBe(true);

    const createdAlarms: Array<{ readonly name: string; readonly when?: number }> = [];
    const clearedAlarms: string[] = [];
    let onAlarm: ((alarm: { readonly name: string }) => void) | undefined;
    webExt.chromeMock["alarms"] = {
      create: (name: string, info: { readonly when?: number }) => {
        createdAlarms.push({ name, ...(info.when !== undefined ? { when: info.when } : {}) });
      },
      clear: (name: string) => {
        clearedAlarms.push(name);
        return Promise.resolve(true);
      },
      onAlarm: {
        addListener: (listener: (alarm: { readonly name: string }) => void) => {
          onAlarm = listener;
        },
      },
    };
    const before = Date.now();
    await setTransientBadge(7, "✓", "#059669", null);
    expect(createdAlarms).toHaveLength(1);
    expect(createdAlarms[0]?.name).toBe("inkade-badge-restore:7");
    expect(createdAlarms[0]?.when).toBeGreaterThanOrEqual(before + 2500);
    onAlarm?.({ name: createdAlarms[0]!.name });
    await handleBadgeRestoreAlarm(createdAlarms[0]!.name);
    expect(clearedAlarms).toContain("inkade-badge-restore:7");
    expect(webExt.badgeTexts.at(-1)).toEqual({ text: "", tabId: 7 });
  });

  test("L4-P2-2: resolved template plan is persisted in the offline payload and replayed equivalently", async () => {
    await saveClipperSettingsForTests({
      serverUrl: "https://api.inkade.test",
      token: "tok_plan",
      defaultSpaceId: asSpaceId("spc_inbox"),
      defaultAppendToDaily: false,
      mirrorImages: true,
      saveHtmlSnapshot: true,
    });
    const template = clipperTemplateSchema.parse({
      id: "tpl_wave2_plan",
      name: "Wave2 Plan",
      triggers: [{ type: "glob", pattern: "https://example.com/*" }],
      behavior: "create",
      titleTemplate: "TPL: {{title}}",
      tagsTemplate: "tpl-tag, reading",
      contentTemplate: "# TPL\n\n{{content}}",
      properties: [{ key: "sourceKind", valueTemplate: "clipped", type: "text" }],
      appendToDaily: true,
      dailyLineTemplate: "- TPL {{title}}",
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });
    await saveStoredClipperTemplates([template]);
    globalThis.fetch = (() =>
      Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof globalThis.fetch;

    await handleClipPageAction({ id: 4, url: SAMPLE_ARTICLE.url, title: SAMPLE_ARTICLE.title });
    const queued = await loadOfflineQueueItems();
    expect(queued).toHaveLength(1);
    const item = queued[0]!;
    expect(item.kind).toBe("clip-page");
    if (item.kind !== "clip-page") return;
    expect(item.payload.title).toBe("TPL: Actions Spec Article");
    expect(item.payload.markdownOverride).toContain("# TPL");
    expect(item.payload.tags?.includes("tpl-tag")).toBe(true);
    expect(item.payload.tags?.includes("reading")).toBe(true);
    expect(item.payload.properties).toEqual({ sourceKind: "clipped" });
    expect(item.payload.dailyLineOverride).toBe("- TPL TPL: Actions Spec Article");
    expect(item.payload.appendToDaily).toBe(true);
    expect(item.payload.mirrorImages).toBe(false);
    expect(item.payload.saveHtmlSnapshot).toBe(false);
    expect(item.payload.templateBehavior).toBe("create");

    const pushed: SyncPushRequest[] = [];
    const apiFetch: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      if (url.includes("/api/v1/clips/lookup")) {
        return jsonResponse({ found: false, normalizedUrl: "", document: null, comments: [], threadBindings: [] });
      }
      if (url.endsWith("/api/v1/sync/push") && method === "POST") {
        const req = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as SyncPushRequest;
        pushed.push(req);
        return jsonResponse({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: "hash_v3",
          syncEpoch: "ep_1",
          serverCurrentSeq: 1,
          results: req.mutations.map((mut) => {
            if (mut.op.op === "object.upsert" && mut.op.entityType === "document") {
              return {
                mutationId: mut.mutationId,
                status: "applied",
                canonicalEntityId: mut.op.entityId,
                newVersion: 1,
                entity: makeDocEntity(mut.op.entityId, mut.op.payload),
              };
            }
            return {
              mutationId: mut.mutationId,
              status: "applied",
              canonicalEntityId: "doc_daily",
              newVersion: 1,
            };
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${url}`));
    };
    const client = createInkadeClient({
      baseUrl: "https://api.inkade.test",
      token: "tok_plan",
      fetch: apiFetch,
    });
    const flushed = await flushOfflineQueue(client, { respectBackoff: false });
    expect(flushed.synced).toBe(1);
    expect(flushed.remaining).toBe(0);
    const createMut = pushed.flatMap((r) => r.mutations).find(
      (m) => m.op.op === "object.upsert" && m.op.entityType === "document",
    );
    expect(createMut?.op.op).toBe("object.upsert");
    if (createMut?.op.op === "object.upsert" && createMut.op.entityType === "document") {
      expect(createMut.op.payload.title).toBe("TPL: Actions Spec Article");
      expect(createMut.op.payload.contentMarkdown).toContain("# TPL");
      expect(createMut.op.payload.tags?.includes("tpl-tag")).toBe(true);
      expect(createMut.op.payload.tags?.includes("reading")).toBe(true);
      expect(createMut.op.payload.properties).toEqual({ sourceKind: "clipped" });
    }
    const dailyMut = pushed
      .flatMap((r) => r.mutations)
      .find((m) => m.op.op === "daily.append");
    expect(dailyMut?.op.op).toBe("daily.append");
    if (dailyMut?.op.op === "daily.append") {
      expect(dailyMut.op.input.contentMarkdown).toBe("- TPL TPL: Actions Spec Article");
    }
  });
});
