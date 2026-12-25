import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act, useState } from "react";
import {
  asApiTokenId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  CONNECT_PRESET_TEMPLATES,
  type ConnectHostKind,
  type CreateApiTokenInput,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { createInkadeClient } from "@inkade/sdk";
import { createTestInkadeClient, makeTestSpace } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { IntegrationsSettings } from "../settings/IntegrationsSettings.tsx";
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

      // No wide-permission preset is pre-selected by default: Generate stays disabled with zero POSTs.
      expect(generateButton()?.disabled).toBe(true);
      expect(
        view.container.querySelector('[data-testid="connect-select-preset-required"]'),
      ).not.toBeNull();
      await act(async () => {
        generateButton()?.click();
        await Promise.resolve();
      });
      expect(mintedPayloads).toHaveLength(0);

      // Explicitly selecting Daily Partner enables Generate scoped strictly to [daily, inbox].
      const dailyPresetButton = Array.from(view.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Daily Partner"),
      );
      expect(dailyPresetButton).toBeTruthy();
      await act(async () => {
        dailyPresetButton?.click();
        await Promise.resolve();
      });

      expect(generateButton()?.disabled).toBe(false);
      await act(async () => {
        generateButton()?.click();
        await Promise.resolve();
      });

      expect(mintedPayloads).toHaveLength(1);
      expect(mintedPayloads[0]?.scope.spaceIds).toEqual([daily.id, inbox.id]);

      // Minting immediately opens TokenRevealDialog gated behind the saved-confirmation checkbox.
      const revealConfirmBox = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLButtonElement>(
            '[data-testid="token-reveal-saved-confirm"]',
          ),
        { label: "TokenRevealDialog opened after preset mint" },
      );
      const revealCloseBtn = () =>
        harness!.document.body.querySelector<HTMLButtonElement>(
          '[data-testid="token-reveal-close-btn"]',
        );
      expect(revealCloseBtn()?.disabled).toBe(true);
      await act(async () => {
        revealConfirmBox.click();
        await Promise.resolve();
      });
      expect(revealCloseBtn()?.disabled).toBe(false);
      await act(async () => {
        revealCloseBtn()?.click();
        await Promise.resolve();
      });

      // Clearing selected spaces disables Generate instead of falling back to '*'.
      const toggleBtn = view.container.querySelector<HTMLButtonElement>('[data-testid="connect-customize-toggle"]');
      await act(async () => {
        toggleBtn?.click();
        await Promise.resolve();
      });
      for (const spaceName of ["Daily", "Inbox"]) {
        const chip = Array.from(view.container.querySelectorAll("button")).find(
          (btn) => btn.textContent?.trim() === spaceName,
        );
        await act(async () => {
          chip?.click();
          await Promise.resolve();
        });
      }
      expect(generateButton()?.disabled).toBe(true);
      expect(
        view.container.querySelector('[data-testid="connect-space-selection-required"]'),
      ).not.toBeNull();
      await act(async () => {
        generateButton()?.click();
        await Promise.resolve();
      });
      expect(mintedPayloads).toHaveLength(1);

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
      expect(
        buildPresetTokenInput(dailyPartner, [], { allowFullWorkspace: true }).scope,
      ).toMatchObject({ spaceIds: "*", denyHardDelete: true });
      const readonlyOracle = CONNECT_PRESET_TEMPLATES.find((p) => p.id === "readonly_oracle")!;
      expect(buildPresetTokenInput(readonlyOracle, []).scope.spaceIds).toBe("*");

      // Four-state progress strip never marks config generated/copied as connected before handshake.
      expect(view.container.querySelector('[data-testid="connect-state-config_generated"]')?.getAttribute("data-state")).toBe("pending");
      expect(view.container.querySelector('[data-testid="connect-state-config_copied"]')?.getAttribute("data-state")).toBe("pending");
      expect(view.container.querySelector('[data-testid="connect-state-handshake_online"]')?.getAttribute("data-state")).toBe("pending");
      expect(view.container.querySelector('[data-testid="connect-state-write_verified"]')?.getAttribute("data-state")).toBe("pending");
      expect(view.container.querySelector('[data-testid="connect-not-yet-connected-note"]')).not.toBeNull();

      // Explicit secondary opt-in confirmation unlocks full workspace scope with denyHardDelete locked true.
      const optIn = view.container.querySelector<HTMLButtonElement>('[data-testid="connect-full-workspace-opt-in"]');
      expect(optIn).not.toBeNull();
      await act(async () => {
        optIn?.click();
        await Promise.resolve();
      });
      expect(generateButton()?.disabled).toBe(true);
      // Space chips are disabled while full workspace opt-in is active.
      const dailyChipWhileFull = Array.from(view.container.querySelectorAll("button")).find(
        (btn) => btn.textContent?.trim() === "Daily",
      );
      expect(dailyChipWhileFull?.disabled).toBe(true);
      const confirmOptIn = view.container.querySelector<HTMLButtonElement>('[data-testid="connect-full-workspace-confirm"]');
      await act(async () => {
        confirmOptIn?.click();
        await Promise.resolve();
      });
      expect(generateButton()?.disabled).toBe(false);
      await act(async () => {
        generateButton()?.click();
        await Promise.resolve();
      });
      expect(mintedPayloads).toHaveLength(2);
      expect(mintedPayloads[1]?.scope).toMatchObject({ spaceIds: "*", denyHardDelete: true });

      const secondRevealConfirm = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLButtonElement>(
            '[data-testid="token-reveal-saved-confirm"]',
          ),
        { label: "TokenRevealDialog opened on second preset mint" },
      );
      await act(async () => {
        secondRevealConfirm.click();
        await Promise.resolve();
      });
      await act(async () => {
        harness!.document.body
          .querySelector<HTMLButtonElement>('[data-testid="token-reveal-close-btn"]')
          ?.click();
        await Promise.resolve();
      });

      // Read-only oracle displays scope disclosure notice.
      const oracleBtn = Array.from(view.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Oracle"),
      );
      await act(async () => {
        oracleBtn?.click();
        await Promise.resolve();
      });
      expect(view.container.querySelector('[data-testid="connect-readonly-disclosure"]')).not.toBeNull();
    } finally {
      await queryClient.cancelQueries();
      await view.unmount();
    }
  });

  it("gates preset and host switches behind confirmation while issued secret is unconfirmed, and clears after confirm or saved check", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const daily = makeTestSpace({ id: asSpaceId("spc_daily"), name: "Daily", slug: "daily" });
    const client = createTestInkadeClient();
    const queryClient = createTestQueryClient();

    function ControlledSection(): React.ReactElement {
      const [issuedSecret, setIssuedSecret] = useState("ink_old_secret");
      const [manualToken, setManualToken] = useState("ink_old_secret");
      const [configCopied, setConfigCopied] = useState(true);
      const [selectedHost, setSelectedHost] = useState<ConnectHostKind>("claude_code");
      return (
        <div>
          <button
            data-testid="test-reissue-secret"
            onClick={() => {
              setIssuedSecret("ink_second_secret");
              setManualToken("ink_second_secret");
              setConfigCopied(true);
            }}
            type="button"
          >
            Reissue
          </button>
          <TokenPresetSection
            configCopied={configCopied}
            hostKinds={["claude_code", "cursor"] as const}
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
            issuedSecret={issuedSecret}
            manualToken={manualToken}
            onConfigCopied={() => setConfigCopied(true)}
            onConfigCopiedChange={setConfigCopied}
            onIssuedSecretChange={setIssuedSecret}
            onManualTokenChange={setManualToken}
            onSelectHost={setSelectedHost}
            onServerAliasChange={() => undefined}
            selectedHost={selectedHost}
            serverAlias="inkade"
            snippetText=""
            spaces={[daily]}
          />
        </div>
      );
    }

    const view = await renderWithApp(<ControlledSection />, { client, queryClient });
    try {
      const findDialogBtn = (label: string): HTMLButtonElement | undefined =>
        Array.from(
          harness!.document.body.querySelectorAll<HTMLButtonElement>(
            '[data-testid="connect-discard-secret-dialog"] button',
          ),
        ).find((btn) => btn.textContent?.trim() === label);

      expect(view.container.textContent).toContain("ink_old_secret");
      expect(
        view.container.querySelector('[data-testid="connect-state-config_copied"]')?.getAttribute("data-state"),
      ).toBe("done");

      // Unconfirmed preset switch opens confirmation dialog and keeps the secret intact.
      const researchPresetButton = Array.from(view.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Research Assistant"),
      );
      await act(async () => {
        researchPresetButton?.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="connect-discard-secret-dialog"]'),
        { label: "discard secret confirm dialog on preset switch" },
      );
      expect(view.container.textContent).toContain("ink_old_secret");

      // Canceling preserves the secret and copied state.
      await act(async () => {
        findDialogBtn("Cancel")?.click();
        await Promise.resolve();
      });
      expect(view.container.textContent).toContain("ink_old_secret");
      expect(
        view.container.querySelector('[data-testid="connect-state-config_copied"]')?.getAttribute("data-state"),
      ).toBe("done");

      // Confirming discard clears the secret, manual token, and progress strip.
      await act(async () => {
        researchPresetButton?.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () => findDialogBtn("Discard and continue"),
        { label: "discard confirm button on preset switch" },
      );
      await act(async () => {
        findDialogBtn("Discard and continue")?.click();
        await Promise.resolve();
      });
      expect(view.container.textContent).not.toContain("ink_old_secret");
      expect(
        view.container.querySelector('[data-testid="connect-state-config_generated"]')?.getAttribute("data-state"),
      ).toBe("pending");
      expect(
        view.container.querySelector('[data-testid="connect-state-config_copied"]')?.getAttribute("data-state"),
      ).toBe("pending");
      const manualInput = view.container.querySelector<HTMLInputElement>(
        'input[placeholder*="existing Bearer"]',
      );
      expect(manualInput?.value ?? "").toBe("");

      // Unconfirmed host switch also preserves the secret until confirmed.
      const reissueBtn = view.container.querySelector<HTMLButtonElement>('[data-testid="test-reissue-secret"]');
      await act(async () => {
        reissueBtn?.click();
        await Promise.resolve();
      });
      expect(view.container.textContent).toContain("ink_second_secret");

      const cursorButton = Array.from(view.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.trim() === "Cursor",
      );
      await act(async () => {
        cursorButton?.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="connect-discard-secret-dialog"]'),
        { label: "discard secret confirm dialog on host switch" },
      );
      expect(view.container.textContent).toContain("ink_second_secret");

      // Confirming saved via checkbox lets host switch clear immediately without nagging.
      await act(async () => {
        findDialogBtn("Cancel")?.click();
        await Promise.resolve();
      });
      const savedCheckbox = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="connect-secret-saved-confirm"]',
      );
      expect(savedCheckbox).not.toBeNull();
      await act(async () => {
        savedCheckbox?.click();
        await Promise.resolve();
      });
      await act(async () => {
        cursorButton?.click();
        await Promise.resolve();
      });
      expect(harness.document.body.querySelector('[data-testid="connect-discard-secret-dialog"]')).toBeNull();
      expect(view.container.textContent).not.toContain("ink_second_secret");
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
        if (url.includes("/api/v1/tokens")) return Promise.resolve(new Response(JSON.stringify({ tokens: [] }), { status: 200 }));
        if (url.includes("/api/v1/audit-batches")) return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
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

  it("does not treat historical token usage as handshake online and scans audit batches beyond 20", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let captured!: ReturnType<typeof useConnectAiWorkspaceState>;
    const auditLimits: string[] = [];
    const token = {
      id: asApiTokenId("tok_old_use"),
      workspaceId: asWorkspaceId("ws_1"),
      name: "Old Token",
      tokenPrefix: "ink_old",
      scope: { permission: "write" as const, spaceIds: "*" as const, includeDescendants: true, denyHardDelete: true },
      lastUsedAt: "2020-01-01T00:00:00.000Z",
      expiresAt: null,
      revokedAt: null,
      createdAt: "2020-01-01T00:00:00.000Z",
      updatedAt: "2020-01-01T00:00:00.000Z",
    };
    const batches = Array.from({ length: 25 }, (_, index) => ({
      batchId: `bat_${index + 1}`,
      executionMode: "autonomous" as const,
      tokenId: index === 24 ? token.id : null,
      tokenName: index === 24 ? token.name : null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      targets: [],
      mutationCount: index === 24 ? 1 : 0,
      reversible: true,
      reversed: false,
      summary: "batch",
    }));
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/tokens")) {
        return Promise.resolve(new Response(JSON.stringify({ tokens: [token] }), { status: 200, headers: { "content-type": "application/json" } }));
      }
      if (url.includes("/api/v1/audit-batches")) {
        const limit = new URL(url).searchParams.get("limit");
        if (limit) auditLimits.push(limit);
        return Promise.resolve(new Response(JSON.stringify({ batches }), { status: 200, headers: { "content-type": "application/json" } }));
      }
      if (url.includes("/api/v1/wake/sessions")) {
        return Promise.resolve(new Response(JSON.stringify({ sessions: [] }), { status: 200, headers: { "content-type": "application/json" } }));
      }
      if (url.includes("/api/v1/spaces")) return Promise.resolve(new Response(JSON.stringify({ spaces: [] }), { status: 200 }));
      if (url.includes("/api/v1/projects")) return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
      if (url.includes("/api/v1/tasks")) return Promise.resolve(new Response(JSON.stringify({ tasks: [] }), { status: 200 }));
      if (url.includes("/api/v1/documents")) return Promise.resolve(new Response(JSON.stringify({ documents: [], total: 0 }), { status: 200 }));
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      userId: asUserId("usr_admin"),
      workspaceId: asWorkspaceId("ws_1"),
      workspaceRole: "admin",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
    });
    function Probe() {
      captured = useConnectAiWorkspaceState();
      return null;
    }
    const view = await renderWithApp(<Probe />, { client, queryClient });
    try {
      await waitForCondition(
        () => captured.activeTokens.length === 1 && captured.verifiedWriteTokenIds.has(token.id),
        { label: "connect AI state loaded with batch 25 verification" },
      );
      expect(captured.hasHandshakeOnline).toBe(false);
      expect(auditLimits[0]).toBe("200");
    } finally {
      await queryClient.cancelQueries();
      await view.unmount();
    }
  });

  it("gates useConnectAiWorkspaceState token admin vs context pack admin via useSessionCapabilities", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let captured!: ReturnType<typeof useConnectAiWorkspaceState>;

    function Probe() {
      captured = useConnectAiWorkspaceState();
      return null;
    }

    const makeClient = () =>
      createTestInkadeClient((input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/v1/spaces")) return Promise.resolve(new Response(JSON.stringify({ spaces: [] }), { status: 200 }));
        if (url.includes("/api/v1/projects")) return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
        if (url.includes("/api/v1/tasks")) return Promise.resolve(new Response(JSON.stringify({ tasks: [] }), { status: 200 }));
        if (url.includes("/api/v1/documents")) return Promise.resolve(new Response(JSON.stringify({ documents: [], total: 0 }), { status: 200 }));
        if (url.includes("/api/v1/wake/sessions")) return Promise.resolve(new Response(JSON.stringify({ sessions: [] }), { status: 200 }));
        if (url.includes("/api/v1/tokens")) return Promise.resolve(new Response(JSON.stringify({ tokens: [] }), { status: 200 }));
        if (url.includes("/api/v1/audit-batches")) return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      });

    // 1. Space-restricted admin token: neither unrestricted admin nor token admin
    const qc1 = createTestQueryClient();
    qc1.setDefaultOptions({ queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 } });
    qc1.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "token",
      userId: null,
      tokenId: asApiTokenId("tok_scoped_adm"),
      workspaceId: asWorkspaceId("ws_1"),
      scope: { permission: "admin", spaceIds: [asSpaceId("spc_daily")], includeDescendants: true, denyHardDelete: true, allowGovernanceMutation: true },
    });
    const view1 = await renderWithApp(<Probe />, { client: makeClient(), queryClient: qc1 });
    try {
      expect(captured.canAdminTokens).toBe(false);
      expect(captured.isAdmin).toBe(false);
      expect(captured.canManageContextPacks).toBe(false);
    } finally {
      await qc1.cancelQueries();
      await view1.unmount();
    }

    // 2. Unrestricted admin token without allowGovernanceMutation: can manage context packs but cannot mint/manage tokens
    const qc2 = createTestQueryClient();
    qc2.setDefaultOptions({ queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 } });
    qc2.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "token",
      userId: null,
      tokenId: asApiTokenId("tok_no_gov"),
      workspaceId: asWorkspaceId("ws_1"),
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true, allowGovernanceMutation: false },
    });
    const view2 = await renderWithApp(<Probe />, { client: makeClient(), queryClient: qc2 });
    try {
      expect(captured.canAdminTokens).toBe(false);
      expect(captured.isAdmin).toBe(false);
      expect(captured.canManageContextPacks).toBe(true);
    } finally {
      await qc2.cancelQueries();
      await view2.unmount();
    }

    // 3. Human workspace admin: both enabled
    const qc3 = createTestQueryClient();
    qc3.setDefaultOptions({ queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 } });
    qc3.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      userId: asUserId("usr_admin"),
      workspaceId: asWorkspaceId("ws_1"),
      workspaceRole: "admin",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
    });
    const view3 = await renderWithApp(<Probe />, { client: makeClient(), queryClient: qc3 });
    try {
      expect(captured.canAdminTokens).toBe(true);
      expect(captured.isAdmin).toBe(true);
      expect(captured.canManageContextPacks).toBe(true);
    } finally {
      await qc3.cancelQueries();
      await view3.unmount();
    }
  });

  it("IntegrationsSettings guards section switching and route navigation while a minted plaintext secret is unconfirmed", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const daily = makeTestSpace({ id: asSpaceId("spc_daily"), name: "Daily", slug: "daily" });
    const inbox = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const navigatedSections: string[] = [];
    const storedTokens: Array<Record<string, unknown>> = [];

    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/tokens") && init?.method === "POST") {
        const parsed = JSON.parse(typeof init.body === "string" ? init.body : "{}") as CreateApiTokenInput;
        const mintedToken = {
          id: "tok_guard_1",
          workspaceId: "ws_1",
          name: parsed.name,
          tokenPrefix: "ink_unconfir",
          scope: parsed.scope,
          lastUsedAt: null,
          expiresAt: null,
          revokedAt: null,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        };
        storedTokens.push(mintedToken);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              rawToken: "ink_unconfirmed_nav_guard_secret",
              token: mintedToken,
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              principalKind: "user",
              userId: "usr_admin",
              workspaceId: "ws_1",
              workspaceRole: "admin",
              scope: {
                permission: "admin",
                spaceIds: "*",
                includeDescendants: true,
                denyHardDelete: false,
                allowGovernanceMutation: true,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(new Response(JSON.stringify({ spaces: [daily, inbox] }), { status: 200, headers: { "content-type": "application/json" } }));
      }
      if (url.includes("/api/v1/projects")) return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
      if (url.includes("/api/v1/tasks")) return Promise.resolve(new Response(JSON.stringify({ tasks: [] }), { status: 200 }));
      if (url.includes("/api/v1/documents")) return Promise.resolve(new Response(JSON.stringify({ documents: [], total: 0 }), { status: 200 }));
      if (url.includes("/api/v1/wake/sessions")) return Promise.resolve(new Response(JSON.stringify({ sessions: [] }), { status: 200 }));
      if (url.includes("/api/v1/tokens")) {
        return Promise.resolve(
          new Response(JSON.stringify({ tokens: storedTokens }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.includes("/api/v1/audit-batches")) return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
      return Promise.resolve(new Response(JSON.stringify({ ok: true, totalTools: 40 }), { status: 200 }));
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [daily, inbox]);
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      userId: asUserId("usr_admin"),
      workspaceId: asWorkspaceId("ws_1"),
      workspaceRole: "admin",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
    });

    const rootRoute = createRootRoute();
    const integrationsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/integrations",
      component: () => (
        <IntegrationsSettings
          onNavigateSection={(next) => {
            navigatedSections.push(next);
            void router.navigate({ to: "/settings/$section", params: { section: next }, replace: true });
          }}
        />
      ),
    });
    const tokensRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/$section",
      component: () => <div data-testid="other-settings-section">Other section</div>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([integrationsRoute, tokensRoute]),
      history: createMemoryHistory({ initialEntries: ["/settings/integrations"] }),
    });

    const view = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      await waitForCondition(
        () => view.container.querySelector('[data-testid="connect-preset-grid"]'),
        { label: "IntegrationsSettings mounted" },
      );

      // Select Daily Partner and mint a one-time secret (leave TokenRevealDialog unconfirmed).
      const dailyBtn = Array.from(view.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Daily Partner"),
      );
      await act(async () => {
        dailyBtn?.click();
        await Promise.resolve();
      });
      const genBtn = Array.from(view.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Generate Scoped Token"),
      );
      await act(async () => {
        genBtn?.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          view.container.querySelector('[data-setting-id="integrations-mcp"]')?.previousElementSibling !== null
            ? true
            : null,
        { label: "hasActiveConnections flipped to true after first token mint" },
      );
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="token-reveal-saved-confirm"]'),
        { label: "TokenRevealDialog stays open after hasActiveConnections flips false -> true" },
      );

      // 1. Clicking "Manage Tokens & Scope Rules" while unconfirmed is intercepted (does not navigate).
      const openTokensBtn = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="integrations-open-tokens-scope"]',
      );
      await act(async () => {
        openTokensBtn?.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          harness!.document.body.querySelector(
            '[data-testid="integrations-leave-unconfirmed-secret-dialog"]',
          ),
        { label: "leave confirm dialog on section switch" },
      );
      expect(navigatedSections).toHaveLength(0);

      // Cancel keeps IntegrationsSettings mounted with the plaintext secret still intact.
      const cancelLeaveBtn = Array.from(
        harness.document.body.querySelectorAll<HTMLButtonElement>(
          '[data-testid="integrations-leave-unconfirmed-secret-dialog"] button',
        ),
      ).find((btn) => btn.textContent?.trim() === "Cancel");
      await act(async () => {
        cancelLeaveBtn?.click();
        await Promise.resolve();
      });
      expect(view.container.textContent).toContain("ink_unconfirmed_nav_guard_secret");

      // 2. Confirming discard via top button ("Manage Tokens & Scope Rules") transitions in a SINGLE
      // confirmation without triggering a second router-blocker popup or desyncing secret state.
      await act(async () => {
        openTokensBtn?.click();
        await Promise.resolve();
      });
      const confirmTopLeaveBtn = await waitForCondition(
        () =>
          Array.from(
            harness!.document.body.querySelectorAll<HTMLButtonElement>(
              '[data-testid="integrations-leave-unconfirmed-secret-dialog"] button',
            ),
          ).find((btn) => btn.textContent?.trim() === "Discard and continue"),
        { label: "top button leave confirm button" },
      );
      expect(router.state.location.pathname).toBe("/settings/integrations");

      await act(async () => {
        confirmTopLeaveBtn.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () => (router.state.location.pathname === "/settings/tokens-scope" ? true : null),
        { label: "router transitioned cleanly in single confirm via onNavigateSection" },
      );
      expect(
        harness.document.body.querySelector(
          '[data-testid="integrations-leave-unconfirmed-secret-dialog"]',
        ),
      ).toBeNull();
      expect(navigatedSections).toEqual(["tokens-scope"]);
    } finally {
      await queryClient.cancelQueries();
      await view.unmount();
    }
  });
});
