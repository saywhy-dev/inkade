import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asCalendarSubId,
  asWorkspaceId,
  type CalendarSubscription,
  type UpdateCalendarSubscriptionInput,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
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

  async function mount(subscriptions: readonly CalendarSubscription[]) {
    harness = installWebDomHarness({ locale: "en-US" });
    const dashboard = {
      updates: [] as { readonly id: string; readonly input: UpdateCalendarSubscriptionInput }[],
      refreshed: [] as string[],
      deleted: [] as string[],
      colorModes: [] as string[],
      clipboard: [] as string[],
    };
    const client = createTestInkadeClient();
    client.calendar.listSubscriptions = () => Promise.resolve(subscriptions);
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
      return Promise.resolve({ subscription: makeSubscription(), syncedCount: 3 });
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

    await act(async () => {
      layers.querySelector('[data-agenda-swatch="#3b82f6"]')?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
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

  it("copies the outbound Inkade ICS feed URL", async () => {
    const dashboard = await mount([]);
    const layers = harness.container.querySelector<HTMLElement>('[data-testid="agenda-calendar-layers"]')!;
    const copyButton = [...layers.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Copy Inkade feed link"),
    );
    click(copyButton);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dashboard.clipboard).toHaveLength(1);
    expect(dashboard.clipboard[0]).toContain("/api/v1/calendar/feed.ics");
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
});
