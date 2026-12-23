import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { TokenScope } from "@inkade/core";
import { act } from "react";
import { toMutableTokenScope } from "../../pages/settings/tokens/token-scope-utils.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { ScopeTreePicker } from "./ScopeTreePicker.tsx";

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("ScopeTreePicker allowedEntityTypes V2 contract", () => {
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    harness?.cleanup();
    harness = null;
  });

  it("keeps an explicit empty trust tier allowlist (fail-closed) and only clears the field on All", async () => {
    const snapshots: TokenScope[] = [];
    const baseScope: TokenScope = {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
      allowedTrustTiers: ["owner_authored"],
    };
    const mountPicker = async (value: TokenScope): Promise<void> => {
      if (mounted) await mounted.unmount();
      mounted = await renderWithApp(
        <ScopeTreePicker
          onChange={(next) => snapshots.push(next)}
          spaces={[makeTestSpace()]}
          value={value}
        />,
        { container: harness!.container },
      );
    };
    await mountPicker(baseScope);
    click(harness!.container.querySelector('[data-testid="scope-trust-owner_authored"]'));
    expect(snapshots.at(-1)?.allowedTrustTiers).toEqual([]);
    expect("allowedTrustTiers" in snapshots.at(-1)!).toBe(true);

    await mountPicker(snapshots.at(-1)!);
    click(harness!.container.querySelector('[data-testid="scope-trust-all-btn"]'));
    expect(snapshots.at(-1)?.allowedTrustTiers).toBeUndefined();
    expect("allowedTrustTiers" in snapshots.at(-1)!).toBe(false);
  });

  it("supports unrestricted, wildcard custom:*, multi-select entity types, and explicit empty deny-all", async () => {
    const snapshots: TokenScope[] = [];
    const baseScope: TokenScope = {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    };

    const renderPicker = async (value: TokenScope) => {
      if (mounted) await mounted.unmount();
      mounted = await renderWithApp(
        <ScopeTreePicker
          availableTags={["arch"]}
          onChange={(next) => snapshots.push(next)}
          spaces={[makeTestSpace()]}
          value={value}
        />,
        { container: harness!.container },
      );
    };

    await renderPicker(baseScope);

    // 1. Clicking explicit deny-all sets allowedEntityTypes = [] (distinct from undefined)
    const denyAllBtn = harness!.container.querySelector('[data-testid="scope-entity-deny-all-btn"]');
    click(denyAllBtn);
    expect(snapshots.at(-1)?.allowedEntityTypes).toEqual([]);
    expect(toMutableTokenScope(snapshots.at(-1)!).allowedEntityTypes).toEqual([]);

    // 2. Clicking custom:* sets ["custom:*"]
    await renderPicker(snapshots.at(-1)!);
    const customBtn = harness!.container.querySelector('[data-testid="scope-entity-custom-wildcard-btn"]');
    click(customBtn);
    expect(snapshots.at(-1)?.allowedEntityTypes).toEqual(["custom:*"]);

    // 3. Toggling individual core entity type ("task") produces ["custom:*", "task"]
    await renderPicker(snapshots.at(-1)!);
    const taskBtn = harness!.container.querySelector('[data-testid="scope-entity-task"]');
    click(taskBtn);
    expect(snapshots.at(-1)?.allowedEntityTypes).toEqual(["custom:*", "task"]);

    // 4. Clicking All resets allowedEntityTypes to undefined (unrestricted)
    await renderPicker(snapshots.at(-1)!);
    const allBtn = harness!.container.querySelector('[data-testid="scope-entity-all-btn"]');
    click(allBtn);
    expect(snapshots.at(-1)?.allowedEntityTypes).toBeUndefined();
    expect("allowedEntityTypes" in toMutableTokenScope(snapshots.at(-1)!)).toBe(false);
  });
});
