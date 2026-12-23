import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asApiTokenId,
  asProjectRuleId,
  asSpaceId,
  asWorkspaceId,
  type ApiTokenRecord,
  type ProjectScopeRule,
  type Space,
} from "@inkade/core";
import { matchProjectScopeRules } from "@inkade/ade-kit";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import { makeTestSpace, WEB_TEST_ISO } from "../../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import { MatchTester } from "../scope-rules/MatchTester.tsx";
import { CreateTokenDialog } from "./CreateTokenDialog.tsx";
import { EditScopeDialog } from "./EditScopeDialog.tsx";
import { toMutableTokenScope } from "./token-scope-utils.ts";
import { TokenRevealDialog } from "./TokenRevealDialog.tsx";

describe("S5.1 Token dialogs & Scope rule MatchTester", () => {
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

  it("CreateTokenDialog blocks empty space selection and requires explicit confirmation for full workspace write", async () => {
    const spaces: readonly Space[] = [
      makeTestSpace({ id: asSpaceId("spc_research"), name: "Research", slug: "research" }),
    ];
    let createdCount = 0;

    mounted = await renderWithApp(
      <CreateTokenDialog
        availableTags={[]}
        onCreate={() => {
          createdCount += 1;
        }}
        onOpenChange={() => undefined}
        open
        pending={false}
        spaces={spaces}
      />,
      { container: harness!.container },
    );

    const submitBtn = () =>
      Array.from(document.body.querySelectorAll("button")).find(
        (btn) => btn.getAttribute("type") === "submit",
      );

    expect(document.body.querySelector('[data-testid="create-token-empty-space-warning"]')).not.toBeNull();
    expect(submitBtn()?.disabled).toBe(true);

    // Toggle All Workspace Spaces checkbox -> still blocked until secondary confirmation checkbox checked.
    const allSpacesCheckbox = Array.from(document.body.querySelectorAll("label")).find((lbl) =>
      lbl.textContent?.includes("All Workspace Spaces"),
    )?.querySelector<HTMLButtonElement>('[role="checkbox"]');
    expect(allSpacesCheckbox).not.toBeNull();
    await act(async () => {
      allSpacesCheckbox?.click();
      await Promise.resolve();
    });

    const confirmBox = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="create-token-all-workspace-confirm"]',
    );
    expect(confirmBox).not.toBeNull();
    expect(submitBtn()?.disabled).toBe(true);

    await act(async () => {
      confirmBox?.click();
      await Promise.resolve();
    });
    expect(submitBtn()?.disabled).toBe(false);
    expect(createdCount).toBe(0);
  });

  it("CreateTokenDialog clears all-workspace confirmation when AutonomyDial switches away from write and requires it again on return", async () => {
    const spaces: readonly Space[] = [
      makeTestSpace({ id: asSpaceId("spc_research"), name: "Research", slug: "research" }),
    ];
    mounted = await renderWithApp(
      <CreateTokenDialog
        availableTags={[]}
        onCreate={() => undefined}
        onOpenChange={() => undefined}
        open
        pending={false}
        spaces={spaces}
      />,
      { container: harness!.container },
    );
    const submitBtn = () =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
        (btn) => btn.getAttribute("type") === "submit",
      );
    const allSpacesCheckbox = Array.from(document.body.querySelectorAll("label")).find((lbl) =>
      lbl.textContent?.includes("All Workspace Spaces"),
    )?.querySelector<HTMLButtonElement>('[role="checkbox"]');
    await act(async () => {
      allSpacesCheckbox?.click();
      await Promise.resolve();
    });
    const confirmBox = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="create-token-all-workspace-confirm"]',
    );
    await act(async () => {
      confirmBox?.click();
      await Promise.resolve();
    });
    expect(submitBtn()?.disabled).toBe(false);

    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-autonomy-stop="read_only"]')?.click();
      await Promise.resolve();
    });
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-autonomy-stop="autonomous"]')?.click();
      await Promise.resolve();
    });
    expect(document.body.querySelector('[data-testid="create-token-all-workspace-confirm"]')).not.toBeNull();
    expect(submitBtn()?.disabled).toBe(true);
  });

  it("EditScopeDialog re-requires confirmation after AutonomyDial leaves and returns to all-workspace write", async () => {
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research", slug: "research" });
    const token: ApiTokenRecord = {
      id: asApiTokenId("tok_full_write"),
      workspaceId: asWorkspaceId("ws_default"),
      name: "Full Write",
      tokenPrefix: "ink_wr",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    let saved = 0;
    mounted = await renderWithApp(
      <EditScopeDialog
        availableTags={[]}
        editingToken={token}
        onClose={() => undefined}
        onSave={() => {
          saved += 1;
        }}
        pending={false}
        spaces={[space]}
      />,
      { container: harness!.container },
    );
    const saveBtn = () =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
        btn.textContent?.includes("Save & Apply Immediately"),
      );
    expect(saveBtn()?.disabled).toBe(false);
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-autonomy-stop="read_only"]')?.click();
      await Promise.resolve();
    });
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-autonomy-stop="autonomous"]')?.click();
      await Promise.resolve();
    });
    const confirmBox = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="edit-scope-all-workspace-confirm"]',
    );
    expect(confirmBox).not.toBeNull();
    expect(saveBtn()?.disabled).toBe(true);
    await act(async () => {
      confirmBox?.click();
      await Promise.resolve();
    });
    expect(saveBtn()?.disabled).toBe(false);
    await act(async () => {
      saveBtn()?.click();
      await Promise.resolve();
    });
    expect(saved).toBe(1);
  });

  it("TokenRevealDialog surfaces retry state on clipboard failure and gates close behind confirmation", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: () => Promise.reject(new Error("Clipboard denied")),
      },
    });
    let closed = false;

    mounted = await renderWithApp(
      <TokenRevealDialog
        onClose={() => {
          closed = true;
        }}
        revealedToken={{ name: "One-Time Token", rawToken: "ink_secret_once_999" }}
      />,
      { container: harness!.container },
    );

    const closeBtn = () =>
      document.body.querySelector<HTMLButtonElement>('[data-testid="token-reveal-close-btn"]');
    expect(closeBtn()?.disabled).toBe(true);

    const copyBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="token-reveal-copy-btn"]',
    );
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    expect(document.body.querySelector('[data-testid="token-reveal-copy-failed"]')).not.toBeNull();

    const confirmBox = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="token-reveal-saved-confirm"]',
    );
    await act(async () => {
      confirmBox?.click();
      await Promise.resolve();
    });
    expect(closeBtn()?.disabled).toBe(false);
    await act(async () => {
      closeBtn()?.click();
      await Promise.resolve();
    });
    expect(closed).toBe(true);
  });

  it("MatchTester displays default drop spaces and narrows matched rule against selected token scope", async () => {
    const research = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research", slug: "research" });
    const inbox = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const spaceById = new Map<Space["id"], Space>([
      [research.id, research],
      [inbox.id, inbox],
    ]);
    const rule: ProjectScopeRule = {
      id: asProjectRuleId("rul_1"),
      workspaceId: asWorkspaceId("ws_default"),
      matchType: "repo_name",
      pattern: "inkade",
      writableSpaceIds: [research.id, inbox.id],
      readonlySpaceIds: [],
      defaultInboxSpaceId: inbox.id,
      defaultResearchSpaceId: research.id,
      extraInstructions: "Stay scoped.",
      priority: 50,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const token: ApiTokenRecord = {
      id: asApiTokenId("tok_reader"),
      workspaceId: rule.workspaceId,
      name: "Read Research Only",
      tokenPrefix: "ink_rdr",
      scope: {
        permission: "read",
        spaceIds: [research.id],
        includeDescendants: true,
        denyHardDelete: true,
      },
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };

    const matchedRules = matchProjectScopeRules("inkade", [rule]);
    mounted = await renderWithApp(
      <MatchTester
        matchedRules={matchedRules}
        onTestInputChange={() => undefined}
        spaceById={spaceById}
        spaces={[research, inbox]}
        testInput="inkade"
        tokens={[token]}
      />,
      { container: harness!.container },
    );

    expect(harness!.container.textContent).toContain("Research");
    expect(harness!.container.textContent).toContain("Inbox");
    expect(harness!.container.textContent).toContain("Default drop");
    expect(harness!.container.textContent).toContain("Narrowing boundary");
  });

  it("toMutableTokenScope preserves explicit empty tagAllowlist deny-all semantics", () => {
    const emptyTagScope = toMutableTokenScope({
      permission: "read",
      spaceIds: [asSpaceId("spc_research")],
      includeDescendants: true,
      denyHardDelete: true,
      tagAllowlist: [],
    });
    expect(emptyTagScope.tagAllowlist).toEqual([]);

    const omittedTagScope = toMutableTokenScope({
      permission: "read",
      spaceIds: [asSpaceId("spc_research")],
      includeDescendants: true,
      denyHardDelete: true,
    });
    expect("tagAllowlist" in omittedTagScope).toBe(false);
  });
});
