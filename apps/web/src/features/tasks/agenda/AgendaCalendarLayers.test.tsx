import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asCalendarSubId,
  asWorkspaceId,
  type CalendarSubscription,
  type UpdateCalendarSubscriptionInput,
} from "@inkade/core";
import { t } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { toastManager } from "@inkade/ui";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../../test-utils/render-with-app.tsx";
import { AgendaCalendarLayers } from "./AgendaCalendarLayers.tsx";

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function makeSubscription(overrides: Partial<CalendarSubscription> = {}): CalendarSubscription {
  return {
    id: asCalendarSubId("cal_layers"),
    workspaceId: asWorkspaceId("ws_default"),
    name: "Team ICS",
    url: "https://example.com/team.ics",
    color: "#6366f1",
    enabled: true,
    etag: null,
    lastModified: null,
    lastSyncedAt: "2026-12-11T08:00:00.000Z",
    lastError: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-11T08:00:00.000Z",
    ...overrides,
  };
}

describe("AgendaCalendarLayers", () => {
  let harness: WebDomHarness;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness.cleanup();
  });

  async function mount(
    subscriptions: readonly CalendarSubscription[],
    overrides?: {
      readonly refreshResult?: { readonly subscription: CalendarSubscription; readonly syncedCount: number };
      readonly createResult?: { readonly subscription: CalendarSubscription; readonly syncedCount: number };
      readonly feedTokenError?: Error;
    },
  ) {
    harness = installWebDomHarness({ locale: "en-US" });
    const dashboard = {
      updates: [] as { readonly id: string; readonly input: UpdateCalendarSubscriptionInput }[],
      refreshed: [] as string[],
      deleted: [] as string[],
      colorModes: [] as string[],
      clipboard: [] as string[],
      feedTokenMints: 0,
    };
    const client = createTestInkadeClient();
    const origCreateFeedToken = client.calendar.createFeedToken.bind(client.calendar);
    client.calendar.createFeedToken = (opts) => {
      dashboard.feedTokenMints += 1;
      return overrides?.feedTokenError ? Promise.reject(overrides.feedTokenError) : origCreateFeedToken(opts);
    };
    client.calendar.listSubscriptions = () => Promise.resolve(subscriptions);
    client.calendar.createSubscription = (input) =>
      Promise.resolve(
        overrides?.createResult ?? {
          subscription: makeSubscription({ name: input.name, url: input.url }),
          syncedCount: 2,
        },
      );
    client.calendar.updateSubscription = (id, input: UpdateCalendarSubscriptionInput) => {
      dashboard.updates.push({ id, input });
      return Promise.resolve(
        makeSubscription({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.url !== undefined ? { url: input.url } : {}),
          ...(input.color !== undefined ? { color: input.color } : {}),
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        }),
      );
    };
    client.calendar.refreshSubscription = (id: Parameters<typeof client.calendar.refreshSubscription>[0]) => {
      dashboard.refreshed.push(id);
      return Promise.resolve(overrides?.refreshResult ?? { subscription: makeSubscription(), syncedCount: 3 });
    };
    client.calendar.deleteSubscription = (id: Parameters<typeof client.calendar.deleteSubscription>[0]) => {
      dashboard.deleted.push(id);
      return Promise.resolve();
    };
    Object.defineProperty(harness.window.navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          dashboard.clipboard.push(text);
          return Promise.resolve();
        },
      },
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.calendarSubscriptions(), subscriptions);
    rendered = await renderWithApp(
      <AgendaCalendarLayers
        colorMode="space"
        onColorModeChange={(mode) => dashboard.colorModes.push(mode)}
        readonly={false}
      />,
      { client, queryClient, container: harness.container },
    );
    return dashboard;
  }

  it("lists subscriptions with last-sync state and recolors them through the API", async () => {
    const dashboard = await mount([makeSubscription()]);
    const layers = harness.container.querySelector<HTMLElement>('[data-testid="agenda-calendar-layers"]')!;
    expect(layers.textContent).toContain("Team ICS");
    expect(layers.querySelector('[data-testid="calendar-subscription-last-synced"]')?.textContent).toContain(
      "Last refreshed",
    );

    expect(layers.querySelector("[data-agenda-swatch]")).toBeNull();
    const swatchTrigger = layers.querySelector<HTMLButtonElement>(
      '[data-agenda-swatch-trigger="cal_layers"]',
    );
    expect(swatchTrigger).not.toBeNull();
    click(swatchTrigger);
    const blueSwatch = await waitForCondition(
      () => harness.document.body.querySelector<HTMLButtonElement>('[data-agenda-swatch="#3b82f6"]'),
      { label: "subscription color swatch popover" },
    );
    await act(async () => {
      blueSwatch.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(dashboard.updates[0]).toEqual({ id: "cal_layers", input: { color: "#3b82f6" } });
  });

  it("toggles visibility, refreshes, and deletes a subscription", async () => {
    const dashboard = await mount([makeSubscription()]);
    const layers = harness.container.querySelector<HTMLElement>('[data-testid="agenda-calendar-layers"]')!;
    const row = layers.querySelector<HTMLElement>('[data-agenda-subscription="cal_layers"]')!;

    await act(async () => {
      row.querySelector('[role="switch"]')?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
    expect(dashboard.updates[0]?.input).toEqual({ enabled: false });

    await act(async () => {
      row.querySelector('button[aria-label="Refresh feed"]')?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dashboard.refreshed).toEqual(["cal_layers"]);

    await act(async () => {
      row.querySelector('button[aria-label="Remove calendar"]')?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dashboard.deleted).toEqual([]);
    const confirmDialog = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="calendar-subscription-delete-confirm"]',
    );
    if (!confirmDialog) throw new Error("Expected calendar delete confirmation");
    await act(async () => {
      [...confirmDialog.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === "Delete")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dashboard.deleted).toEqual(["cal_layers"]);
  });

  it("mints an expiring ink_feed_ credential and copies the authenticated ICS feed URL", async () => {
    const dashboard = await mount([]);
    const layers = harness.container.querySelector<HTMLElement>('[data-testid="agenda-calendar-layers"]')!;
    const copyButton = [...layers.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Copy Inkade feed link"),
    );
    await act(async () => {
      copyButton?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dashboard.feedTokenMints).toBe(1);
    expect(dashboard.clipboard).toHaveLength(1);
    expect(dashboard.clipboard[0]).toContain("/api/v1/calendar/feed.ics");
    expect(dashboard.clipboard[0]).toContain("token=ink_feed_test_secret");
  });

  it("shows localized error toast without copying when createFeedToken fails with 403", async () => {
    const toasts: { readonly type?: string | undefined; readonly title?: unknown; readonly description?: unknown }[] = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => { toasts.push({ type: opts.type, title: opts.title, description: opts.description }); return origAdd(opts); }) as typeof toastManager.add;
    try {
      const dashboard = await mount([], { feedTokenError: Object.assign(new Error("Internal ACL table denied"), { status: 403, code: "FORBIDDEN" }) });
      const copyButton = [...harness.container.querySelector<HTMLElement>('[data-testid="agenda-calendar-layers"]')!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Copy Inkade feed link"));
      await act(async () => { copyButton?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); await Promise.resolve(); await Promise.resolve(); });
      expect(dashboard.feedTokenMints).toBe(1);
      expect(dashboard.clipboard).toHaveLength(0);
      expect(toasts.some((item) => item.type === "success")).toBe(false);
      expect(toasts).toContainEqual({ type: "error", title: "Calendar operation failed", description: "You do not have permission to perform this action." });
    } finally { toastManager.add = origAdd; }
  });

  it("switches the task color mode and reports sync errors", async () => {
    const dashboard = await mount([makeSubscription({ lastError: "404 feed not found" })]);
    const layers = harness.container.querySelector<HTMLElement>('[data-testid="agenda-calendar-layers"]')!;
    expect(layers.textContent).toContain("404 feed not found");
    click(layers.querySelector('[data-agenda-color-mode="project"]'));
    expect(dashboard.colorModes).toEqual(["project"]);
  });

  it("hides destructive subscription controls in read-only mode", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.calendarSubscriptions(), [makeSubscription()]);
    rendered = await renderWithApp(
      <AgendaCalendarLayers colorMode="priority" onColorModeChange={() => undefined} readonly />,
      { queryClient, container: harness.container },
    );
    const layers = harness.container.querySelector<HTMLElement>('[data-testid="agenda-calendar-layers"]')!;
    expect(layers.querySelector('button[aria-label="Remove calendar"]')).toBeNull();
    expect(layers.textContent).toContain("Team ICS");
  });

  it("emits an error toast instead of fake 0-event success when manual refresh returns lastError", async () => {
    const toasts: { readonly type?: string | undefined; readonly title?: unknown; readonly description?: unknown }[] = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toasts.push({ type: opts.type, title: opts.title, description: opts.description });
      return origAdd(opts);
    }) as typeof toastManager.add;

    try {
      await mount([makeSubscription()], {
        refreshResult: {
          subscription: makeSubscription({ lastError: "HTTP 502 Bad Gateway" }),
          syncedCount: 0,
        },
      });
      const row = harness.container.querySelector<HTMLElement>('[data-agenda-subscription="cal_layers"]')!;
      await act(async () => {
        row.querySelector('button[aria-label="Refresh feed"]')?.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(toasts.some((item) => item.type === "success")).toBe(false);
      expect(toasts).toContainEqual({
        type: "error",
        title: "Calendar operation failed",
        description: String(t("errors.internalError")),
      });
    } finally {
      toastManager.add = origAdd;
    }
  });

  it("emits an error toast instead of fake 0-event success when initial subscription sync returns lastError", async () => {
    const toasts: { readonly type?: string | undefined; readonly title?: unknown; readonly description?: unknown }[] = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toasts.push({ type: opts.type, title: opts.title, description: opts.description });
      return origAdd(opts);
    }) as typeof toastManager.add;

    try {
      await mount([], {
        createResult: {
          subscription: makeSubscription({ lastError: "HTTP 404 Not Found" }),
          syncedCount: 0,
        },
      });
      const layers = harness.container.querySelector<HTMLElement>('[data-testid="agenda-calendar-layers"]')!;
      const addButton = [...layers.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
        button.textContent?.includes("Subscribe"),
      );
      click(addButton);

      const form = layers.querySelector("form")!;
      const nameInput = form.querySelector<HTMLInputElement>('input[placeholder*="Team"]')!;
      const urlInput = form.querySelector<HTMLInputElement>('input[type="url"]')!;
      const setVal = (input: HTMLInputElement, val: string) => {
        const proto = Object.getPrototypeOf(input) as HTMLInputElement;
        Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, val);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      };

      await act(async () => {
        setVal(nameInput, "Broken Feed");
        setVal(urlInput, "https://example.com/broken.ics");
        await Promise.resolve();
      });
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(toasts.some((item) => item.type === "success")).toBe(false);
      expect(toasts).toContainEqual({
        type: "error",
        title: "Calendar operation failed",
        description: "The requested item could not be found. It may have been moved or deleted.",
      });
    } finally {
      toastManager.add = origAdd;
    }
  });
});
