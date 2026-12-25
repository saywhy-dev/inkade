import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asWorkspaceId,
  type AiSettingsRecord,
  type StorageBucketsResponse,
  type TestEmbeddingResult,
  type WorkspaceSummary,
} from "@inkade/core";
import { toastManager } from "@inkade/ui";
import { act } from "react";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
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
  modelKey: "local:local-128",
  dimensions: 128,
  indexedEntities: 0,
  totalEntities: 0,
  totalChunks: 0,
  indexedChunks: 0,
  pendingJobs: 0,
  lastIndexedAt: null,
  reindexing: { active: false, processedEntities: 0, totalEntities: 0, processedChunks: 0 },
};

function makeFetch(
  requests: RecordedFetch[],
  options: {
    readonly aiSettings?: () => AiSettingsRecord;
    readonly patchStatus?: number;
    readonly patchSettings?: () => AiSettingsRecord;
    readonly testEmbeddingResult?: () => TestEmbeddingResult;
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
    if (url.includes("/api/v1/ai/test-embedding") && method === "POST") {
      return Promise.resolve(
        jsonResponse(
          options.testEmbeddingResult
            ? options.testEmbeddingResult()
            : {
                ok: true,
                provider: "local",
                model: "local-128",
                modelKey: "local:local-128",
                dimensions: 128,
                latencyMs: 5,
              },
        ),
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
    globalThis.fetch = Object.assign(fetchImpl, { preconnect: originalFetch.preconnect });
    resetInkadeClient();
    const client = createTestInkadeClient(fetchImpl);
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<IntelligenceSettings />, { container, client });
    await flushUi(10);
    return container;
  }

  it("keeps unsaved Base URL / model drafts alive and fires zero immediate PUT requests when toggling enabled (saveMode=form)", async () => {
    const requests: RecordedFetch[] = [];
    const container = await mountSettings(requests, {
      patchSettings: () => makeAiSettings({ enabled: true, provider: "ollama", baseUrl: "http://localhost:11434/v1" }),
      aiSettings: () => makeAiSettings({ enabled: false }),
    });

    const baseUrlInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Base URL"]',
    );
    expect(baseUrlInput).not.toBeNull();
    expect(baseUrlInput!.closest("[inert]")).toBeNull();
    await setInput(baseUrlInput!, "http://localhost:11434/v1");
    expect(baseUrlInput!.value).toBe("http://localhost:11434/v1");

    const toggle = findSwitch(container);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      toggle.click();
      await Promise.resolve();
    });
    await flushUi(10);

    // saveMode="form": toggling enabled only dirties the form draft; zero immediate PUT/PATCH.
    const immediateWrites = requests.filter(
      (r) => r.url.includes("/api/v1/ai/settings") && r.method !== "GET",
    );
    expect(immediateWrites).toHaveLength(0);
    expect(findSwitch(container).getAttribute("aria-checked")).toBe("true");
    expect(
      container.querySelector<HTMLInputElement>('input[aria-label="Base URL"]')!.value,
    ).toBe("http://localhost:11434/v1");

    // Atomic single save submits enabled + custom Ollama endpoint together.
    const submitBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="intelligence-unified-save-bar"] button[type="submit"]',
    );
    expect(submitBtn).not.toBeNull();
    expect(submitBtn!.disabled).toBe(false);
    await act(async () => {
      submitBtn!.click();
      await Promise.resolve();
    });
    await flushUi(10);

    const writes = requests.filter(
      (r) => r.url.includes("/api/v1/ai/settings") && r.method !== "GET",
    );
    expect(writes).toHaveLength(1);
    expect((writes[0]!.body as { enabled?: boolean }).enabled).toBe(true);
    expect((writes[0]!.body as { baseUrl?: string }).baseUrl).toBe("http://localhost:11434/v1");
    expect(findSwitch(container).getAttribute("aria-checked")).toBe("true");
  });

  it("allows editing endpoint and saving once without deadlock even when server rejects the default endpoint", async () => {
    const requests: RecordedFetch[] = [];
    const container = await mountSettings(requests, { patchStatus: 403 });

    const toggle = findSwitch(container);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    const baseUrlInput = container.querySelector<HTMLInputElement>('input[aria-label="Base URL"]');
    expect(baseUrlInput).not.toBeNull();
    expect(baseUrlInput!.closest("[inert]")).toBeNull();

    await act(async () => {
      toggle.click();
      await Promise.resolve();
    });
    await flushUi(10);

    // No immediate PUT fired on toggle — form remains editable and non-inert.
    expect(
      requests.filter((r) => r.url.includes("/api/v1/ai/settings") && r.method !== "GET"),
    ).toHaveLength(0);
    expect(findSwitch(container).getAttribute("aria-checked")).toBe("true");
    expect(
      container.querySelector<HTMLInputElement>('input[aria-label="Base URL"]')!.closest("[inert]"),
    ).toBeNull();
  });

  it("omits baseUrl when disabling AI without changing baseUrl so unreachable/localhost endpoints can be turned off (C-P1-12)", async () => {
    const requests: RecordedFetch[] = [];
    const container = await mountSettings(requests, {
      aiSettings: () =>
        makeAiSettings({
          enabled: true,
          provider: "custom",
          baseUrl: "http://127.0.0.1:9/v1",
          model: "local-test",
        }),
      patchSettings: () =>
        makeAiSettings({
          enabled: false,
          provider: "custom",
          baseUrl: "http://127.0.0.1:9/v1",
          model: "local-test",
        }),
    });

    const toggle = findSwitch(container);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => {
      toggle.click();
      await Promise.resolve();
    });
    await flushUi(6);

    const submitBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="intelligence-unified-save-bar"] button[type="submit"]',
    );
    expect(submitBtn?.disabled).toBe(false);
    await act(async () => {
      submitBtn!.click();
      await Promise.resolve();
    });
    await flushUi(10);

    const writes = requests.filter(
      (r) => r.url.includes("/api/v1/ai/settings") && r.method !== "GET",
    );
    expect(writes).toHaveLength(1);
    const body = writes[0]!.body as Record<string, unknown>;
    expect(body.enabled).toBe(false);
    expect("baseUrl" in body).toBe(false);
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

  it("registers an unsaved-changes blocker while AI gateway credentials are dirty", async () => {
    const requests: RecordedFetch[] = [];
    const container = await mountSettings(requests);
    expect(useWorkspaceShellStore.getState().unsavedBlockers.settings?.shouldBlock ?? false).toBe(false);

    const baseUrlInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Base URL"]',
    );
    await setInput(baseUrlInput!, "https://dirty-leave.example.com/v1");
    await flushUi(4);

    const blocker = useWorkspaceShellStore.getState().unsavedBlockers.settings;
    expect(blocker?.shouldBlock).toBe(true);
    expect(blocker?.confirmMessage).toContain("unsaved AI gateway");
  });

  it("keeps AI gateway always expanded and non-inert when disabled, reveals external embedding inputs only for non-local providers, and folds tech diagnostics in SettingsDisclosure", async () => {
    const requests: RecordedFetch[] = [];
    const container = await mountSettings(requests, {
      aiSettings: () => makeAiSettings({ enabled: false, embeddingProvider: "local" }),
    });

    const providerSelect = container.querySelector<HTMLElement>(
      'button[role="combobox"][aria-label="Provider Preset"]',
    );
    const baseUrlInput = container.querySelector<HTMLInputElement>('input[aria-label="Base URL"]');
    expect(providerSelect?.closest("[inert]")).toBeNull();
    expect(baseUrlInput?.closest("[inert]")).toBeNull();

    const disclosures = Array.from(container.querySelectorAll<HTMLElement>('[data-slot="grid-disclosure"]'));
    // External Embedding endpoint GridDisclosure (collapsed when embeddingProvider="local")
    expect(disclosures[0]?.getAttribute("data-open")).toBe("false");

    // Index Health group hides prominent rebuild when healthy, revealing Reindex Now on manual toggle
    expect(findSwitch(container).getAttribute("aria-checked")).toBe("false");
    const manualRebuildToggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="rag-manual-rebuild-toggle"]',
    );
    expect(manualRebuildToggle).not.toBeNull();
    await act(async () => {
      manualRebuildToggle!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    const reindexBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
      btn.textContent?.includes("Reindex Now"),
    );
    expect(reindexBtn).toBeDefined();

    // Technical diagnostics disclosure starts collapsed and opens on click
    const techDisclosure = container.querySelector<HTMLElement>(
      '[data-setting-id="rag-tech-diagnostics"][data-slot="settings-disclosure"]',
    );
    expect(techDisclosure).not.toBeNull();
    expect(techDisclosure!.getAttribute("data-open")).toBe("false");

    const techToggle = techDisclosure!.querySelector<HTMLButtonElement>("button");
    await act(async () => {
      techToggle!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    expect(techDisclosure!.getAttribute("data-open")).toBe("true");
    expect(techDisclosure!.textContent).toContain("Compact Vector Hybrid Search Engine");
    expect(techDisclosure!.textContent).toContain("Copy Diagnostics");

    // Switching embedding provider to non-local opens the external endpoint GridDisclosure & exposes Save
    const embSelect = container.querySelector<HTMLButtonElement>(
      'button[role="combobox"][aria-label="Embedding Provider"]',
    );
    expect(embSelect).not.toBeNull();
    await act(async () => {
      embSelect!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    const openaiOption = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (node) => node.textContent?.includes("OpenAI Embeddings"),
    );
    expect(openaiOption).toBeDefined();
    await act(async () => {
      openaiOption!.click();
      await Promise.resolve();
    });
    await flushUi(4);

    const updatedDisclosures = Array.from(
      container.querySelectorAll<HTMLElement>('[data-slot="grid-disclosure"]'),
    );
    expect(updatedDisclosures[0]?.getAttribute("data-open")).toBe("true");
    const submitBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-testid="intelligence-unified-save-bar"] button[type="submit"]'),
    );
    expect(submitBtns).toHaveLength(1);
    expect(submitBtns[0]?.disabled).toBe(false);
  });

  it("shows error toast and alert banner when embedding test resolves with ok=false instead of fake success", async () => {
    const requests: RecordedFetch[] = [];
    const toasts: { readonly type?: string | undefined; readonly title?: unknown; readonly description?: unknown }[] = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toasts.push({ type: opts.type, title: opts.title, description: opts.description });
      return origAdd(opts);
    }) as typeof toastManager.add;

    try {
      const container = await mountSettings(requests, {
        testEmbeddingResult: () => ({
          ok: false,
          provider: "openai",
          model: "text-embedding-3-small",
          modelKey: "openai:text-embedding-3-small",
          dimensions: 0,
          latencyMs: 42,
          message: "401 Incorrect API key provided",
        }),
      });

      const testBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
        btn.textContent?.includes("Test Connection"),
      );
      expect(testBtn).toBeDefined();
      await act(async () => {
        testBtn!.click();
        await Promise.resolve();
      });
      await flushUi(10);

      expect(toasts.some((item) => item.type === "success")).toBe(false);
      const errToast = toasts.find((item) => item.type === "error");
      expect(errToast?.title).toBe("Embedding connection test failed");
      expect(typeof errToast?.description).toBe("string");
      expect(String(errToast?.description)).not.toContain("401 Incorrect API key provided");
      const alert = container.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain("Embedding connection test failed");
      expect(alert?.querySelector("details")?.textContent).toContain("401 Incorrect API key provided");
      expect(container.textContent).not.toContain("Connected · 0d");
    } finally {
      toastManager.add = origAdd;
    }
  });

  it("shows success toast and Connected status when embedding test resolves with ok=true", async () => {
    const requests: RecordedFetch[] = [];
    const toasts: { readonly type?: string | undefined; readonly title?: unknown; readonly description?: unknown }[] = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toasts.push({ type: opts.type, title: opts.title, description: opts.description });
      return origAdd(opts);
    }) as typeof toastManager.add;

    try {
      const container = await mountSettings(requests, {
        testEmbeddingResult: () => ({
          ok: true,
          provider: "local",
          model: "local-128",
          modelKey: "local:local-128",
          dimensions: 128,
          latencyMs: 7,
        }),
      });

      const testBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
        btn.textContent?.includes("Test Connection"),
      );
      expect(testBtn).toBeDefined();
      await act(async () => {
        testBtn!.click();
        await Promise.resolve();
      });
      await flushUi(10);

      expect(toasts.some((item) => item.type === "error")).toBe(false);
      expect(toasts.some((item) => item.type === "success" && String(item.title).includes("Connected · 128d · 7 ms"))).toBe(true);
      expect(container.textContent).toContain("Connected · 128d · 7 ms (local-128)");
      expect(container.querySelector('[role="alert"]')).toBeNull();
    } finally {
      toastManager.add = origAdd;
    }
  });

  it("renders a single unified save bar and fails closed when whoami request fails", async () => {
    const requests: RecordedFetch[] = [];
    const baseFetch = makeFetch(requests, {});
    const fetchImpl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(jsonResponse({ error: { message: "unavailable" } }, 500));
      }
      return baseFetch(input, init);
    };
    globalThis.fetch = Object.assign(fetchImpl, { preconnect: originalFetch.preconnect });
    resetInkadeClient();
    const client = createTestInkadeClient(fetchImpl);
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<IntelligenceSettings />, { container, client });
    await flushUi(10);

    const saveBars = container.querySelectorAll('[data-testid="intelligence-unified-save-bar"]');
    expect(saveBars).toHaveLength(1);
    const submitBtns = container.querySelectorAll('form button[type="submit"]');
    expect(submitBtns).toHaveLength(1);
    expect((submitBtns[0] as HTMLButtonElement).disabled).toBe(true);
    expect(findSwitch(container).disabled).toBe(true);
  });
});
