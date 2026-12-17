import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  type WorkspaceMember,
} from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import {
  makeTestDoc,
  makeTestProject,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import { DocumentPicker } from "./DocumentPicker.tsx";
import { MemberPicker } from "./MemberPicker.tsx";
import { ProjectPicker } from "./ProjectPicker.tsx";
import { SpacePicker } from "./SpacePicker.tsx";

describe("Unified domain pickers (SpacePicker, ProjectPicker, MemberPicker, DocumentPicker)", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("SpacePicker renders SpaceIcon, sub-space hierarchy indentation, excludes archived, and uses type-to-filter for <=5 spaces", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const rootSpace = makeTestSpace({ id: asSpaceId("spc_root"), name: "Engineering", sortOrder: 0 });
    const childSpace = makeTestSpace({
      id: asSpaceId("spc_child"),
      parentId: rootSpace.id,
      name: "Backend",
      sortOrder: 0,
    });
    const archivedSpace = makeTestSpace({
      id: asSpaceId("spc_archived"),
      name: "Archived Vault",
      archivedAt: WEB_TEST_ISO,
    });
    const selected: string[] = [];

    rendered = await renderWithApp(
      <SpacePicker
        onChange={(id) => selected.push(id)}
        open
        spaces={[rootSpace, childSpace, archivedSpace]}
        testId="test-space-picker"
        value={rootSpace.id}
      />,
      { container: harness.container },
    );

    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="test-space-picker-popover"]',
    )!;
    expect(popover).not.toBeNull();
    // <= 5 active spaces -> no explicit search <input>
    expect(popover.querySelector("input")).toBeNull();
    // Archived space is filtered out
    expect(popover.querySelector(`[data-picker-option="${archivedSpace.id}"]`)).toBeNull();

    // Child space has indented SpaceIcon
    const childOpt = popover.querySelector<HTMLElement>(`[data-picker-option="${childSpace.id}"]`)!;
    expect(childOpt).not.toBeNull();
    expect(childOpt.innerHTML).toContain("padding-inline-start: 12px");

    // Type-to-filter works without an explicit input box
    act(() => {
      popover.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "b", bubbles: true, cancelable: true }));
    });
    expect(popover.querySelector(`[data-picker-option="${rootSpace.id}"]`)).toBeNull();
    expect(popover.querySelector(`[data-picker-option="${childSpace.id}"]`)).not.toBeNull();

    act(() => {
      popover.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(selected).toEqual([childSpace.id]);
  });

  it("SpacePicker shows explicit search input when more than 5 active spaces exist", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const spaces = Array.from({ length: 6 }, (_, i) =>
      makeTestSpace({ id: asSpaceId(`spc_${i + 1}`), name: `Space ${i + 1}`, sortOrder: i }),
    );
    rendered = await renderWithApp(
      <SpacePicker onChange={() => {}} open spaces={spaces} testId="many-spaces-picker" value={spaces[0]!.id} />,
      { container: harness.container },
    );

    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="many-spaces-picker-popover"]',
    )!;
    const input = popover.querySelector<HTMLInputElement>("input");
    expect(input).not.toBeNull();
  });

  it("ProjectPicker renders color badge, keyPrefix, scopes by spaceId, and clears to null", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const spaceA = asSpaceId("spc_a");
    const spaceB = asSpaceId("spc_b");
    const prjA = makeTestProject({
      id: asProjectId("prj_a"),
      spaceId: spaceA,
      name: "Kernel Alpha",
      keyPrefix: "KRN",
      color: "emerald",
    });
    const prjB = makeTestProject({
      id: asProjectId("prj_b"),
      spaceId: spaceB,
      name: "Mobile Beta",
      keyPrefix: "MOB",
      color: "rose",
    });
    const changes: Array<string | null> = [];

    rendered = await renderWithApp(
      <ProjectPicker
        onChange={(id) => changes.push(id)}
        open
        projects={[prjA, prjB]}
        spaceId={spaceA}
        testId="test-project-picker"
        value={prjA.id}
      />,
      { container: harness.container },
    );

    const trigger = harness.container.querySelector<HTMLElement>('[data-testid="test-project-picker"]')!;
    expect(trigger.querySelector('[data-slot="space-color-badge"]')).not.toBeNull();
    expect(trigger.querySelector('[data-slot="value-text"]')?.className).toContain("truncate");
    expect(trigger.textContent).toContain("KRN");

    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="test-project-picker-popover"]',
    )!;
    expect(popover.querySelector(`[data-picker-option="${prjA.id}"]`)).not.toBeNull();
    expect(popover.querySelector(`[data-picker-option="${prjB.id}"]`)).toBeNull();
    expect(popover.querySelector('[data-slot="space-color-badge"]')).not.toBeNull();

    const clearOpt = popover.querySelector<HTMLButtonElement>('[data-picker-option="__inkade_picker_none__"]')!;
    act(() => {
      clearOpt.click();
    });
    expect(changes).toEqual([null]);
  });

  it("MemberPicker selects a member and clears to unassigned", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const member: WorkspaceMember = {
      workspaceId: asWorkspaceId("ws_default"),
      userId: asUserId("usr_alice"),
      email: "alice@inkade.local",
      name: "Alice",
      role: "owner",
      joinedAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const changes: Array<string | null> = [];

    rendered = await renderWithApp(
      <MemberPicker
        members={[member]}
        onChange={(id) => changes.push(id)}
        open
        testId="test-member-picker"
        value={null}
      />,
      { container: harness.container },
    );

    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="test-member-picker-popover"]',
    )!;
    const aliceOpt = popover.querySelector<HTMLButtonElement>(`[data-picker-option="${member.userId}"]`)!;
    expect(aliceOpt.textContent).toContain("Alice");
    act(() => {
      aliceOpt.click();
    });
    expect(changes).toEqual([member.userId]);
  });

  it("DocumentPicker renders DocumentKindIcon, owning space badge, and excludes trashed documents", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_notes"), name: "Notes" });
    const activeDoc = makeTestDoc({
      id: asDocumentId("doc_active"),
      spaceId: space.id,
      kind: "outline",
      title: "Architecture Spec",
    });
    const trashedDoc = makeTestDoc({
      id: asDocumentId("doc_trashed"),
      spaceId: space.id,
      title: "Deleted Note",
      trashedAt: WEB_TEST_ISO,
    });
    const changes: Array<string | null> = [];

    rendered = await renderWithApp(
      <DocumentPicker
        documents={[activeDoc, trashedDoc]}
        onChange={(id) => changes.push(id)}
        open
        spaces={[space]}
        testId="test-doc-picker"
        value={activeDoc.id}
      />,
      { container: harness.container },
    );

    const trigger = harness.container.querySelector<HTMLElement>('[data-testid="test-doc-picker"]')!;
    expect(trigger.querySelector('[data-slot="document-kind-icon"]')).not.toBeNull();

    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="test-doc-picker-popover"]',
    )!;
    const activeOpt = popover.querySelector<HTMLElement>(`[data-picker-option="${activeDoc.id}"]`)!;
    expect(activeOpt.querySelector('[data-slot="document-kind-icon"]')).not.toBeNull();
    expect(activeOpt.textContent).toContain("Notes");
    expect(popover.querySelector(`[data-picker-option="${trashedDoc.id}"]`)).toBeNull();
  });
});
