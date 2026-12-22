import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId, evaluateScopeAccess, type TokenScope } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace } from "../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../test-utils/render-with-app.tsx";
import { ClipperPairPage } from "./ClipperPairPage.tsx";

describe("ClipperPairPage clip-only scope invariants", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("includes attachment_meta in recommended scope and blocks admin/unrestricted escalation in custom mode", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const createdScopes: TokenScope[] = [];

    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const json = (payload: unknown) =>
        Promise.resolve(
          new Response(JSON.stringify(payload), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      if (url.includes("/api/v1/spaces")) {
        return json({ spaces: [inboxSpace] });
      }
      if (url.includes("/api/v1/documents")) {
        return json({ documents: [], total: 0, hasMore: false });
      }
      if (url.includes("/api/v1/tokens") && init?.method === "POST") {
        const parsed = JSON.parse(typeof init.body === "string" ? init.body : "{}") as {
          name: string;
          scope: TokenScope;
        };
        createdScopes.push(parsed.scope);
        return json({
          token: { id: "tok_pair_1", name: parsed.name, scope: parsed.scope },
          rawToken: "ink_raw_pair_1",
        });
      }
      return json({});
    });

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<ClipperPairPage />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(
        () => harness?.container.querySelector("form") !== null,
        { label: "ClipperPairPage form mounted" },
      );

      // Recommended mode: denyHardDelete is locked (no switch to disable it).
      expect(harness.container.querySelector("#pair-deny-hard-delete")).toBeNull();

      // Switch to custom mode: admin permission and unrestricted entity-type buttons must be absent.
      const customTab = Array.from(harness.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Custom"),
      );
      expect(customTab).toBeTruthy();
      act(() => {
        customTab?.click();
      });

      await waitForCondition(
        () => harness?.container.querySelector('[data-testid="scope-deny-hard-delete-locked"]') !== null,
        { label: "custom clip-only picker mounted with locked denyHardDelete" },
      );
      expect(harness.container.querySelector('[data-testid="scope-entity-all-btn"]')).toBeNull();
      expect(
        harness.container.querySelector('[data-testid="scope-entity-custom-wildcard-btn"]'),
      ).toBeNull();
      expect(harness.container.querySelector('[data-testid="scope-entity-attachment_meta"]')).not.toBeNull();

      // Submit form and verify created token scope allows attachment_meta writes and denies hard delete/governance.
      const submitBtn = harness.container.querySelector<HTMLButtonElement>('button[type="submit"]');
      expect(submitBtn).toBeTruthy();
      act(() => {
        submitBtn?.click();
      });

      await waitForCondition(() => createdScopes.length === 1, {
        label: "token created via ClipperPairPage",
      });

      const issued = createdScopes[0]!;
      expect(issued.permission).toBe("write");
      expect(issued.denyHardDelete).toBe(true);
      expect(issued.allowGovernanceMutation).toBe(false);
      expect(issued.allowedEntityTypes).toContain("attachment_meta");
      expect(
        evaluateScopeAccess(
          issued,
          "write",
          { entityType: "attachment_meta", spaceId: inboxSpace.id },
          [inboxSpace],
        ).allowed,
      ).toBe(true);
      expect(
        evaluateScopeAccess(
          issued,
          "write",
          { entityType: "task", spaceId: inboxSpace.id },
          [inboxSpace],
        ).allowed,
      ).toBe(false);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
