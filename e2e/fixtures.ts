import { randomUUID } from "node:crypto";
import { cloneDefaultUserPreferences } from "../packages/core/src/preferences.ts";
import { type APIRequestContext, test as base, expect, type Page } from "@playwright/test";

export const E2E_DEFAULT_PREFERENCES = cloneDefaultUserPreferences();
const E2E_TIMEZONE = "Asia/Shanghai";

export { expect };

export const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";
export const E2E_FIXTURE_URL = "https://e2e-fixture.inkade.test/article";

let counter = 0;
export function uniqueSuffix(prefix = "e2e"): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}`;
}

/**
 * Returns today's YYYY-MM-DD in Asia/Shanghai (matching Playwright's browser timezoneId)
 * so GitHub Actions UTC hosts never drift across midnight relative to the browser.
 */
export function getTodayLocalDate(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: E2E_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function shiftDateString(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split("-").map((n) => Number.parseInt(n, 10));
  const dt = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, (d ?? 1) + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/** Moves a document to trash to obtain its confirmed generation before permanent cleanup. */
export async function hardDeleteDocumentViaTrash(
  request: APIRequestContext,
  documentId: string,
): Promise<void> {
  const encodedId = encodeURIComponent(documentId);
  const trashed = await apiJson<{ document?: { trashGeneration?: string } }>(
    request,
    "POST",
    `/api/v1/documents/${encodedId}/trash`,
  ).catch(() => null);
  const generation = trashed?.body?.document?.trashGeneration;
  if (!generation) return;
  await apiJson(
    request,
    "DELETE",
    `/api/v1/documents/${encodedId}?hard=true&expectedTrashGeneration=${encodeURIComponent(generation)}`,
  ).catch(() => undefined);
}

export function createPlaceholderTrashGeneration(): string {
  return randomUUID();
}

export async function apiJson<T>(
  request: APIRequestContext,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  options?: {
    readonly data?: unknown;
    readonly token?: string | undefined;
  },
): Promise<{ readonly status: number; readonly body: T }> {
  const headers: Record<string, string> = {};
  if (options?.token) {
    headers["authorization"] = `Bearer ${options.token}`;
  }
  const res = await request.fetch(path, {
    method,
    headers,
    ...(options?.data !== undefined ? { data: options.data } : {}),
  });
  const text = await res.text();
  let parsed: T;
  try {
    parsed = JSON.parse(text) as T;
  } catch {
    parsed = text as unknown as T;
  }
  return { status: res.status(), body: parsed };
}

/**
 * Initializes default zh-CN locale and clean appearance storage once per page session
 * (guarded by sessionStorage so in-test locale/skin switches survive `page.reload()`).
 */
export async function resetClientAppearanceAndLocale(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      const sentinelKey = "__inkade_e2e_locale_init__";
      if (!window.sessionStorage.getItem(sentinelKey)) {
        window.sessionStorage.setItem(sentinelKey, "1");
        window.localStorage.setItem("inkade:locale", "zh-CN");
      }
    } catch {
      // ignore storage restrictions on opaque origins
    }
  });
}

export interface E2eSeeder {
  trackDocument(documentId: string): void;
  trackOutlineNode(nodeId: string): void;
  trackTask(taskId: string): void;
  trackComment(commentId: string): void;
  trackProject(projectId: string): void;
  trackToken(tokenId: string): void;
  trackBinding(bindingId: string): void;
  trackShare(shareId: string): void;
  trackPublicSite(siteId: string): void;
  trackSavedView(viewId: string): void;
  trackCalendarSubscription(subscriptionId: string): void;
  trackScopeRule(ruleId: string): void;
  trackSpace(spaceId: string): void;
  onCleanup(fn: () => Promise<void>): void;
  createDocument<T extends { readonly id: string } = { readonly id: string }>(
    data: Record<string, unknown>,
  ): Promise<T>;
  createToken<
    T extends { readonly token: { readonly id: string }; readonly rawToken: string } = {
      readonly token: { readonly id: string };
      readonly rawToken: string;
    },
  >(
    data: Record<string, unknown>,
  ): Promise<T>;
  createBinding<T extends { readonly id: string } = { readonly id: string }>(
    data: Record<string, unknown>,
  ): Promise<T>;
  cleanup(): Promise<void>;
}

function createE2eSeeder(request: APIRequestContext): E2eSeeder {
  const docIds = new Set<string>();
  const outlineNodeIds = new Set<string>();
  const taskIds = new Set<string>();
  const commentIds = new Set<string>();
  const projectIds = new Set<string>();
  const tokenIds = new Set<string>();
  const bindingIds = new Set<string>();
  const shareIds = new Set<string>();
  const siteIds = new Set<string>();
  const viewIds = new Set<string>();
  const subIds = new Set<string>();
  const scopeRuleIds = new Set<string>();
  const spaceIds = new Set<string>();
  const cleanupCallbacks: Array<() => Promise<void>> = [];

  return {
    trackDocument(id) {
      docIds.add(id);
    },
    trackOutlineNode(id) {
      outlineNodeIds.add(id);
    },
    trackTask(id) {
      taskIds.add(id);
    },
    trackComment(id) {
      commentIds.add(id);
    },
    trackProject(id) {
      projectIds.add(id);
    },
    trackToken(id) {
      tokenIds.add(id);
    },
    trackBinding(id) {
      bindingIds.add(id);
    },
    trackShare(id) {
      shareIds.add(id);
    },
    trackPublicSite(id) {
      siteIds.add(id);
    },
    trackSavedView(id) {
      viewIds.add(id);
    },
    trackCalendarSubscription(id) {
      subIds.add(id);
    },
    trackScopeRule(id) {
      scopeRuleIds.add(id);
    },
    trackSpace(id) {
      spaceIds.add(id);
    },
    onCleanup(fn) {
      cleanupCallbacks.push(fn);
    },
    async createDocument<T extends { readonly id: string } = { readonly id: string }>(
      data: Record<string, unknown>,
    ): Promise<T> {
      const res = await apiJson<{ readonly document: T }>(request, "POST", "/api/v1/documents", {
        data,
      });
      expect(res.status, `Seeder failed to create document: ${JSON.stringify(res.body)}`).toBe(201);
      docIds.add(res.body.document.id);
      return res.body.document;
    },
    async createToken<
      T extends { readonly token: { readonly id: string }; readonly rawToken: string } = {
        readonly token: { readonly id: string };
        readonly rawToken: string;
      },
    >(data: Record<string, unknown>): Promise<T> {
      const res = await apiJson<T>(request, "POST", "/api/v1/tokens", { data });
      expect(res.status, `Seeder failed to create token: ${JSON.stringify(res.body)}`).toBe(201);
      tokenIds.add(res.body.token.id);
      return res.body;
    },
    async createBinding<T extends { readonly id: string } = { readonly id: string }>(
      data: Record<string, unknown>,
    ): Promise<T> {
      const res = await apiJson<{ readonly binding: T }>(
        request,
        "POST",
        "/api/v1/thread-bindings",
        { data },
      );
      expect(
        res.status === 200 || res.status === 201,
        `Seeder failed to create binding: ${JSON.stringify(res.body)}`,
      ).toBe(true);
      bindingIds.add(res.body.binding.id);
      return res.body.binding;
    },
    async cleanup(): Promise<void> {
      for (const fn of [...cleanupCallbacks].reverse()) {
        await fn().catch(() => undefined);
      }
      for (const id of [...bindingIds]) {
        await apiJson(request, "DELETE", `/api/v1/thread-bindings/${encodeURIComponent(id)}`).catch(
          () => undefined,
        );
      }
      for (const id of [...outlineNodeIds]) {
        await apiJson(request, "DELETE", `/api/v1/outline-nodes/${encodeURIComponent(id)}`).catch(
          () => undefined,
        );
      }
      for (const id of [...shareIds]) {
        await apiJson(request, "DELETE", `/api/v1/share-links/${encodeURIComponent(id)}`).catch(
          () => undefined,
        );
      }
      for (const id of [...siteIds]) {
        await apiJson(request, "DELETE", `/api/v1/public-sites/${encodeURIComponent(id)}`).catch(
          () => undefined,
        );
      }
      for (const id of [...viewIds]) {
        await apiJson(request, "DELETE", `/api/v1/saved-views/${encodeURIComponent(id)}`).catch(
          () => undefined,
        );
      }
      for (const id of [...subIds]) {
        await apiJson(
          request,
          "DELETE",
          `/api/v1/calendar-subscriptions/${encodeURIComponent(id)}`,
        ).catch(() => undefined);
      }
      for (const id of [...scopeRuleIds]) {
        await apiJson(request, "DELETE", `/api/v1/scope-rules/${encodeURIComponent(id)}`).catch(
          () => undefined,
        );
      }
      for (const id of [...docIds]) {
        await hardDeleteDocumentViaTrash(request, id);
      }
      for (const id of [...commentIds]) {
        await apiJson(request, "DELETE", `/api/v1/comments/${encodeURIComponent(id)}`).catch(
          () => undefined,
        );
      }
      for (const id of [...taskIds]) {
        await apiJson(request, "DELETE", `/api/v1/tasks/${encodeURIComponent(id)}?hard=true`).catch(
          () => undefined,
        );
      }
      for (const id of [...projectIds]) {
        await apiJson(request, "DELETE", `/api/v1/projects/${encodeURIComponent(id)}`).catch(
          () => undefined,
        );
      }
      for (const id of [...spaceIds]) {
        await apiJson(request, "POST", `/api/v1/spaces/${encodeURIComponent(id)}/archive`).catch(
          () => undefined,
        );
      }
      for (const id of [...tokenIds]) {
        await apiJson(request, "POST", `/api/v1/tokens/${encodeURIComponent(id)}/revoke`).catch(
          () => undefined,
        );
      }
      cleanupCallbacks.length = 0;
      bindingIds.clear();
      outlineNodeIds.clear();
      taskIds.clear();
      commentIds.clear();
      projectIds.clear();
      shareIds.clear();
      siteIds.clear();
      viewIds.clear();
      subIds.clear();
      scopeRuleIds.clear();
      docIds.clear();
      spaceIds.clear();
      tokenIds.clear();
    },
  };
}

export const test = base.extend<
  {
    readonly disableAnimations: boolean;
    readonly seeder: E2eSeeder;
    readonly seedTest: void;
  },
  {
    readonly workerBaseUrl: string;
  }
>({
  workerBaseUrl: [
    async ({}, use) => {
      const { startE2eWorkerServer } = await import("./worker-server.ts");
      const server = await startE2eWorkerServer();
      try {
        await use(server.baseUrl);
      } finally {
        await server.stop();
      }
    },
    { scope: "worker" },
  ],
  baseURL: async ({ workerBaseUrl }, use) => {
    await use(workerBaseUrl);
  },
  disableAnimations: [false, { option: true }],
  seeder: async ({ request }, use) => {
    const seeder = createE2eSeeder(request);
    try {
      await use(seeder);
    } finally {
      await seeder.cleanup();
    }
  },
  seedTest: [
    async ({ page, request, disableAnimations }, use) => {
      await apiJson(request, "PATCH", "/api/v1/preferences", {
        data: E2E_DEFAULT_PREFERENCES,
      });
      await resetClientAppearanceAndLocale(page);
      if (disableAnimations) {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.addInitScript(() => {
          const injectStyle = () => {
            if (document.getElementById("__inkade-e2e-no-anim__")) return;
            const style = document.createElement("style");
            style.id = "__inkade-e2e-no-anim__";
            style.textContent =
              "*, *::before, *::after { transition-property: none !important; transition-duration: 0ms !important; animation-name: none !important; animation-duration: 0ms !important; scroll-behavior: auto !important; }";
            (document.head ?? document.documentElement)?.appendChild(style);
          };
          if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", injectStyle, { once: true });
          } else {
            injectStyle();
          }
        });
      }
      try {
        await use();
      } finally {
        await apiJson(request, "PATCH", "/api/v1/preferences", {
          data: E2E_DEFAULT_PREFERENCES,
        }).catch(() => undefined);
      }
    },
    { auto: true },
  ],
});
