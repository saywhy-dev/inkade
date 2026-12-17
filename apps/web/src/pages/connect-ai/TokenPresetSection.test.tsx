import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import {
  asSpaceId,
  CONNECT_PRESET_TEMPLATES,
  type CreateApiTokenInput,
} from "@inkade/core";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createInkadeClient } from "@inkade/sdk";
import { createTestInkadeClient, makeTestSpace } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { buildPresetTokenInput, TokenPresetSection } from "./TokenPresetSection.tsx";
import { useConnectAiWorkspaceState } from "./useConnectAiWorkspaceState.ts";

describe("Connect AI TokenPresetSection & fail-closed space boundaries", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("materializes presetSpaceIds at init, enforces requiresSpaceSelection, and fails closed on empty selection", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const daily = makeTestSpace({ id: asSpaceId("spc_daily"), name: "Daily", slug: "daily" });
    const inbox = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const mintedPayloads: CreateApiTokenInput[] = [];

    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/tokens") && init?.method === "POST") {
        const rawBody = typeof init.body === "string" ? init.body : "{}";
        const parsed = JSON.parse(rawBody) as CreateApiTokenInput;
        mintedPayloads.push(parsed);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              rawToken: "ink_test_minted_123",
              token: {
                id: "tok_test_1",
                workspaceId: "ws_default",
                name: parsed.name,
                tokenPrefix: "ink_test_min",
                scope: parsed.scope,
                lastUsedAt: null,
                expiresAt: null,
                revokedAt: null,
                createdAt: "2026-12-01T00:00:00.000Z",
              },
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    const queryClient = createTestQueryClient();

    const view = await renderWithApp(
      <TokenPresetSection
        hostKinds={["claude_code"]}
        hostLabelMap={{
          claude_code: "Claude Code",
          cursor: "Cursor",
          codex: "Codex",
          antigravity: "Antigravity",
          copilot: "Copilot",
          opencode: "OpenCode",
          pi: "Pi",
          bb_paseo: "BB",
          http_url: "HTTP",
        }}
        isAdmin
        issuedSecret=""
        manualToken=""
        onIssuedSecretChange={() => undefined}
        onManualTokenChange={() => undefined}
        onSelectHost={() => undefined}
        onServerAliasChange={() => undefined}
        selectedHost="claude_code"
        serverAlias="inkade"
        snippetText=""
        spaces={[daily, inbox]}
      />,
      { client, queryClient },
    );

    try {
      const generateButton = (): HTMLButtonElement | undefined =>
        Array.from(view.container.querySelectorAll("button")).find((btn) =>
          btn.textContent?.includes("Generate Scoped Token"),
        );

      expect(generateButton()?.disabled).toBe(false);
      await act(async () => {
        generateButton()?.click();
        await Promise.resolve();
      });

      expect(mintedPayloads).toHaveLength(1);
      expect(mintedPayloads[0]?.scope.spaceIds).toEqual([daily.id, inbox.id]);

      // Switching to research_assistant (requiresSpaceSelection: true) with no matching "research" space
      // automatically reveals customization and blocks Generate instead of falling back to '*'.
      const researchPresetButton = Array.from(view.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Research Assistant"),
      );
      expect(researchPresetButton).toBeTruthy();
      await act(async () => {
        researchPresetButton?.click();
        await Promise.resolve();
      });

      expect(generateButton()?.disabled).toBe(true);
      expect(
        view.container.querySelector('[data-testid="connect-space-selection-required"]'),
      ).not.toBeNull();
      expect(view.container.textContent).not.toContain("All Spaces");

      const dailyPartner = CONNECT_PRESET_TEMPLATES.find((p) => p.id === "daily_partner")!;
      expect(() => buildPresetTokenInput(dailyPartner, [])).toThrow();
      const readonlyOracle = CONNECT_PRESET_TEMPLATES.find((p) => p.id === "readonly_oracle")!;
      expect(buildPresetTokenInput(readonlyOracle, []).scope.spaceIds).toBe("*");
    } finally {
      await queryClient.cancelQueries();
      await view.unmount();
    }
  });

  it("defaults useConnectAiWorkspaceState isAdmin to false when whoami has not loaded", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let capturedIsAdmin: boolean | undefined;
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      fetch: (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/v1/whoami")) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "pending" } }), {
              status: 401,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        if (url.includes("/api/v1/spaces")) return Promise.resolve(new Response(JSON.stringify({ spaces: [] }), { status: 200 }));
        if (url.includes("/api/v1/projects")) return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
        if (url.includes("/api/v1/tasks")) return Promise.resolve(new Response(JSON.stringify({ tasks: [] }), { status: 200 }));
        if (url.includes("/api/v1/documents")) return Promise.resolve(new Response(JSON.stringify({ documents: [] }), { status: 200 }));
        if (url.includes("/api/v1/wake/sessions")) return Promise.resolve(new Response(JSON.stringify({ sessions: [] }), { status: 200 }));
        return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
      },
    });
    const queryClient = createTestQueryClient();

    function Probe() {
      const state = useConnectAiWorkspaceState();
      capturedIsAdmin = state.isAdmin;
      return null;
    }

    const view = await renderWithApp(<Probe />, { client, queryClient });
    try {
      expect(capturedIsAdmin).toBe(false);
    } finally {
      await queryClient.cancelQueries();
      await view.unmount();
    }
  });
});
