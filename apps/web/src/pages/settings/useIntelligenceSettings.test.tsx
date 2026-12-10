import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asWorkspaceId,
  type AiSettingsRecord,
  type StorageBucketsResponse,
  type WorkspaceSummary,
} from "@inkade/core";
import { act } from "react";
import { resetInkadeClient } from "../../lib/api.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { IntelligenceSettings } from "./IntelligenceSettings.tsx";

interface RecordedFetch {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function flushUi(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function makeAiSettings(overrides: Partial<AiSettingsRecord> = {}): AiSettingsRecord {
  return {
    workspaceId: asWorkspaceId("ws_default"),
    enabled: false,
    provider: "openai",
    baseUrl: "https://saved.example.com/v1",
    model: "saved-model",
    hasApiKey: true,
    apiKeyMasked: "sk-…abcd",
    temperature: 0.7,
    embeddingProvider: "local",
    embeddingBaseUrl: "",
    embeddingModel: "local-128",
    hasEmbeddingApiKey: false,
    embeddingApiKeyMasked: null,
    updatedAt: WEB_TEST_ISO,
    ...overrides,
  };
}

const SUMMARY: WorkspaceSummary = {
  workspaceId: asWorkspaceId("ws_default"),
  spaces: [],
  tags: [],
  dailyActivity: [],
} as unknown as WorkspaceSummary;

const BUCKETS: StorageBucketsResponse = {
  articleCount: 0,
  outlineCount: 0,
  clipCount: 0,
  totalDocumentCount: 0,
  trashedDocumentCount: 0,
  indexedCount: 0,
  attachmentCount: 0,
  attachmentBytes: 0,
  contentBytes: 0,
  totalUsedBytes: 0,
  quotaLimitBytes: 1024,
  usedRatio: 0,
  remainingPercent: 100,
  buckets: [],
};

const INDEX_STATUS = {
  provider: "local",
  model: "local-128",
  dimensions: 128,
  indexedDocuments: 0,
  indexedChunks: 0,
  totalDocuments: 0,
  pendingJobs: 0,
  lastIndexedAt: null,
  reindexing: { active: false, processedDocs: 0, totalDocs: 0 },
};

function makeFetch(
  requests: RecordedFetch[],
  options: {
    readonly aiSettings?: () => AiSettingsRecord;
    readonly patchStatus?: number;
    readonly patchSettings?: () => AiSettingsRecord;
  },
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const aiSettings = options.aiSettings ?? (() => makeAiSettings());
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = undefined;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    requests.push({ method, url, body });

    if (url.includes("/api/v1/ai/settings") && method === "GET") {
      return Promise.resolve(jsonResponse({ settings: aiSettings() }));
    }
    if (url.includes("/api/v1/ai/settings") && (method === "PATCH" || method === "POST" || method === "PUT")) {
      if (options.patchStatus && options.patchStatus >= 400) {
        return Promise.resolve(jsonResponse({ error: { message: "gateway offline" } }, options.patchStatus));
      }
      return Promise.resolve(
        jsonResponse({ settings: options.patchSettings ? options.patchSettings() : aiSettings() }),
      );
    }
    if (url.includes("/api/v1/workspace/summary")) return Promise.resolve(jsonResponse(SUMMARY));
    if (url.includes("/api/v1/workspace/storage-buckets")) return Promise.resolve(jsonResponse(BUCKETS));
    if (url.includes("/api/v1/search/index-status")) {
      return Promise.resolve(jsonResponse({ status: INDEX_STATUS }));
    }
    if (url.includes("/api/v1/whoami")) {
      return Promise.resolve(
        jsonResponse({
          principalKind: "owner",
          tokenId: null,
          workspaceId: "ws_default",
          scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
          visibleSpaces: [],
        }),
      );
    }
    return Promise.resolve(jsonResponse({ ok: true }));
  };
}

function findSwitch(container: HTMLElement): HTMLButtonElement {
  const node = container.querySelector<HTMLButtonElement>('button[role="switch"]');
  expect(node).not.toBeNull();
  return node!;
}

async function setInput(input: HTMLInputElement, value: string): Promise<void> {
  const proto = Object.getPrototypeOf(input) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
  await act(async () => {
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
}

describe("useIntelligenceSettings instant AI toggle", () => {
  const originalFetch = globalThis.fetch;
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    resetInkadeClient();
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    globalThis.fetch = originalFetch;
    resetInkadeClient();
    harness?.cleanup();
    harness = null;
  });

  async function mountSettings(
    requests: RecordedFetch[],
    options: Parameters<typeof makeFetch>[1] = {},
  ): Promise<HTMLElement> {
    const fetchImpl = makeFetch(requests, options);
    globalThis.fetch = fetchImpl as unknown as typeof fetch;
    resetInkadeClient();
    const client = createTestInkadeClient(fetchImpl);
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<IntelligenceSettings />, { container, client });
    await flushUi(10);
    return container;
  }

  it("keeps unsaved Base URL / model drafts alive after an instant toggle succeeds", async () => {
    const requests: RecordedFetch[] = [];
    const container = await mountSettings(requests, {
      patchSettings: () => makeAiSettings({ enabled: true }),
      aiSettings: () => makeAiSettings({ enabled: false }),
    });

    const baseUrlInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Base URL"]',
    );
    expect(baseUrlInput).not.toBeNull();
    await setInput(baseUrlInput!, "https://draft.example.com/v1");
    expect(baseUrlInput!.value).toBe("https://draft.example.com/v1");

    const toggle = findSwitch(container);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      toggle.click();
      await Promise.resolve();
    });
    await flushUi(10);

    const patch = requests.find(
      (r) => r.url.includes("/api/v1/ai/settings") && r.method !== "GET",
    );
    expect(patch).toBeDefined();
    expect((patch!.body as { enabled?: boolean }).enabled).toBe(true);

    // Optimistic ON, and the unsaved Base URL draft is NOT wiped by the success path.
    expect(findSwitch(container).getAttribute("aria-checked")).toBe("true");
    expect(
      container.querySelector<HTMLInputElement>('input[aria-label="Base URL"]')!.value,
    ).toBe("https://draft.example.com/v1");
  });

  it("rolls the switch back to its previous value when the instant toggle fails", async () => {
    const requests: RecordedFetch[] = [];
    const container = await mountSettings(requests, { patchStatus: 500 });

    const toggle = findSwitch(container);
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    await act(async () => {
      toggle.click();
      await Promise.resolve();
    });
    await flushUi(10);

    const patch = requests.find(
      (r) => r.url.includes("/api/v1/ai/settings") && r.method !== "GET",
    );
    expect(patch).toBeDefined();
    // Honest rollback: the switch returns to the persisted value instead of lying.
    expect(findSwitch(container).getAttribute("aria-checked")).toBe("false");
  });

  it("exposes a discard-changes action only while the credentials form is dirty", async () => {
    const requests: RecordedFetch[] = [];
    const container = await mountSettings(requests);

    const findDiscard = (): HTMLButtonElement | undefined =>
      Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
        (btn.textContent ?? "").includes("Discard changes"),
      );

    expect(findDiscard()).toBeUndefined();

    const baseUrlInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Base URL"]',
    );
    await setInput(baseUrlInput!, "https://dirty.example.com/v1");
    await flushUi(4);

    const discard = findDiscard();
    expect(discard).toBeDefined();
    await act(async () => {
      discard!.click();
      await Promise.resolve();
    });
    await flushUi(6);

    expect(
      container.querySelector<HTMLInputElement>('input[aria-label="Base URL"]')!.value,
    ).toBe("https://saved.example.com/v1");
    expect(findDiscard()).toBeUndefined();
  });
});
