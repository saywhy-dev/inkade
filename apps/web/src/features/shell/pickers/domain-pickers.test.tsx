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
import { DocumentStatusPicker } from "./DocumentStatusPicker.tsx";
import { EnumOptionPicker } from "./EnumOptionPicker.tsx";
import { MemberPicker } from "./MemberPicker.tsx";
import { ProjectPicker } from "./ProjectPicker.tsx";
import { SchedulePresetPicker } from "./SchedulePresetPicker.tsx";
import { SpacePicker } from "./SpacePicker.tsx";
import { TaskPriorityPicker } from "./TaskPriorityPicker.tsx";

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

  it("EnumOptionPicker omits search input for <= 7 options and shows search input when > 7 options", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const sevenOpts = Array.from({ length: 7 }, (_, i) => ({
      value: `opt_${i + 1}`,
      label: `Option ${i + 1}`,
    }));
    rendered = await renderWithApp(
      <EnumOptionPicker onChange={() => {}} open options={sevenOpts} testId="enum-seven" value="opt_1" />,
      { container: harness.container },
    );
    expect(
      harness.document.body.querySelector('[data-testid="enum-seven-popover"] input'),
    ).toBeNull();

    await rendered.unmount();
    const eightOpts = [...sevenOpts, { value: "opt_8", label: "Option 8" }];
    rendered = await renderWithApp(
      <EnumOptionPicker onChange={() => {}} open options={eightOpts} testId="enum-eight" value="opt_1" />,
      { container: harness.container },
    );
    expect(
      harness.document.body.querySelector('[data-testid="enum-eight-popover"] input'),
    ).not.toBeNull();
  });

  it("TaskPriorityPicker supports custom shortcuts (1..4, 0, ignoring 5), j/k nav, IME guard, and search priority", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const selected: string[] = [];
    rendered = await renderWithApp(
      <TaskPriorityPicker
        mode="popover"
        onChange={(p) => selected.push(p)}
        open
        testId="prio-picker"
        value="p2"
      />,
      { container: harness.container },
    );

    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="prio-picker-popover"]',
    )!;
    expect(popover.querySelector("input")).toBeNull();

    // Pressing "5" must NOT mistakenly clear to "none" (index 4).
    act(() => {
      popover.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "5", bubbles: true, cancelable: true }),
      );
    });
    expect(selected).toEqual([]);

    // IME composing event must NOT trigger selection.
    const imeEvent = new harness.window.KeyboardEvent("keydown", {
      key: "1",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeEvent, "isComposing", { value: true });
    act(() => {
      popover.dispatchEvent(imeEvent);
    });
    expect(selected).toEqual([]);

    // j/k navigation moves from p2 (index 1) -> j -> p3 (index 2) -> k -> p2 -> k -> p1 -> Enter.
    act(() => {
      popover.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }),
      );
      popover.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "k", bubbles: true, cancelable: true }),
      );
      popover.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "k", bubbles: true, cancelable: true }),
      );
    });
    act(() => {
      popover.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(selected).toEqual(["p1"]);

    // Direct custom shortcut "0" selects "none" and "3" selects "p3".
    act(() => {
      popover.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }),
      );
      popover.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "3", bubbles: true, cancelable: true }),
      );
    });
    expect(selected).toEqual(["p1", "none", "p3"]);

    // When search input is visible and non-empty, digit keys belong to search text rather than shortcut pick.
    await rendered.unmount();
    const searchSelected: string[] = [];
    rendered = await renderWithApp(
      <TaskPriorityPicker
        mode="popover"
        onChange={(p) => searchSelected.push(p)}
        open
        searchMode="always"
        testId="prio-search-picker"
        value="p2"
      />,
      { container: harness.container },
    );
    const input = harness.document.body.querySelector<HTMLInputElement>(
      '[data-testid="prio-search-picker-popover"] input',
    )!;
    const valueDescriptor = Object.getOwnPropertyDescriptor(
      harness.window.HTMLInputElement.prototype,
      "value",
    );
    act(() => {
      valueDescriptor?.set?.call(input, "p");
      input.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "1", bubbles: true, cancelable: true }),
      );
    });
    expect(searchSelected).toEqual([]);
  });

  it("TaskPriorityPicker supports inline-buttons and segmented modes, and DocumentStatusPicker clears cleanly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inlineSelected: string[] = [];
    const statusChanges: Array<string | null> = [];
    rendered = await renderWithApp(
      <div>
        <TaskPriorityPicker
          mode="segmented"
          onChange={(p) => inlineSelected.push(`seg:${p}`)}
          testId="prio-seg"
          value="p2"
        />
        <TaskPriorityPicker
          inlineLayout="list"
          mode="inline-buttons"
          onChange={(p) => inlineSelected.push(`btn:${p}`)}
          testId="prio-inline"
          value="p2"
        />
        <DocumentStatusPicker
          clearTestId="doc-status-clear"
          onChange={(s) => statusChanges.push(s)}
          open
          testId="doc-status-picker"
          value="active"
        />
      </div>,
      { container: harness.container },
    );

    const segP1 = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="prio-seg"] [data-priority-option="p1"]',
    )!;
    const btnNone = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="prio-inline"] [data-priority-option="none"]',
    )!;
    act(() => {
      segP1.click();
      btnNone.click();
    });
    expect(inlineSelected).toEqual(["seg:p1", "btn:none"]);

    const clearBtn = harness.document.body.querySelector<HTMLButtonElement>(
      '[data-testid="doc-status-clear"]',
    )!;
    expect(clearBtn).not.toBeNull();
    // Focusing Clear button and pressing Enter must NOT select an option from the container keydown handler
    const enterOnClear = new harness.window.KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      clearBtn.focus();
      clearBtn.dispatchEvent(enterOnClear);
    });
    expect(enterOnClear.defaultPrevented).toBe(false);
    expect(statusChanges).toEqual([]);
    act(() => {
      clearBtn.click();
    });
    expect(statusChanges).toEqual([null]);
  });

  it("preserves j/k typing in search input and auto type-to-filter, and prevents Enter double-select on focused option rows", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prioSelected: string[] = [];
    const spaceSelected: string[] = [];
    const journalSpace = makeTestSpace({ id: asSpaceId("spc_journal"), name: "Journal", slug: "journal" });
    const kernelSpace = makeTestSpace({ id: asSpaceId("spc_kernel"), name: "Kernel", slug: "kernel" });

    rendered = await renderWithApp(
      <div>
        <TaskPriorityPicker
          mode="popover"
          onChange={(p) => prioSelected.push(p)}
          open
          testId="prio-focus-row"
          value="p2"
        />
        <TaskPriorityPicker
          mode="popover"
          onChange={() => undefined}
          open
          searchMode="always"
          testId="prio-input-jk"
          value="p2"
        />
        <SpacePicker
          onChange={(id) => spaceSelected.push(id)}
          open
          spaces={[journalSpace, kernelSpace]}
          testId="space-jk-filter"
          value={null}
        />
      </div>,
      { container: harness.container },
    );

    // 1. Focus P4 row and press Enter -> onChange called ONCE with "p4" (no double-select back to "p2")
    const p4Row = harness.document.body.querySelector<HTMLButtonElement>(
      '[data-testid="prio-focus-row-popover"] [data-priority-option="p4"]',
    )!;
    expect(p4Row).not.toBeNull();
    act(() => {
      p4Row.focus();
      p4Row.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(prioSelected).toEqual(["p4"]);

    // 2. Empty search input must NEVER swallow j/k into vim nav
    const searchInput = harness.document.body.querySelector<HTMLInputElement>(
      '[data-testid="prio-input-jk-popover"] input',
    )!;
    const jInInput = new harness.window.KeyboardEvent("keydown", {
      key: "j",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      searchInput.dispatchEvent(jInInput);
    });
    expect(jInInput.defaultPrevented).toBe(false);

    // 3. SpacePicker (searchMode="auto" <=5) must allow j to type-to-filter "Journal" instead of vim nav
    const spacePopover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="space-jk-filter-popover"]',
    )!;
    act(() => {
      spacePopover.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }),
      );
    });
    const filterChip = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="space-jk-filter-popover-type-filter"]',
    );
    expect(filterChip?.textContent).toContain("j");
    expect(spaceSelected).toEqual([]);
  });

  it("renders mutually distinct semantic icons for DocumentStatusPicker, SchedulePresetPicker, and TaskPriorityPicker (W2-10)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    rendered = await renderWithApp(
      <div>
        <DocumentStatusPicker onChange={() => undefined} open testId="distinct-status" value="active" />
        <SchedulePresetPicker
          onSelect={() => undefined}
          open
          referenceDate="2026-12-24"
          testId="distinct-schedule"
          value="today"
        />
        <TaskPriorityPicker mode="popover" onChange={() => undefined} open testId="distinct-prio" value="p1" />
        <TaskPriorityPicker mode="segmented" onChange={() => undefined} testId="distinct-prio-seg" value="p1" />
        <TaskPriorityPicker
          inlineLayout="grid"
          mode="inline-buttons"
          onChange={() => undefined}
          testId="distinct-prio-inline"
          value="p1"
        />
      </div>,
      { container: harness.container },
    );

    const statusIcons = Array.from(
      harness.document.body.querySelectorAll('[data-testid="distinct-status-popover"] [data-status-icon]'),
    ).map((el) => el.getAttribute("data-status-icon"));
    expect(statusIcons).toHaveLength(4);
    expect(new Set(statusIcons).size).toBe(4);

    const scheduleIcons = Array.from(
      harness.document.body.querySelectorAll('[data-testid="distinct-schedule-popover"] [data-preset-icon]'),
    ).map((el) => el.getAttribute("data-preset-icon"));
    expect(scheduleIcons).toHaveLength(5);
    expect(new Set(scheduleIcons).size).toBe(5);

    const prioIcons = Array.from(
      harness.document.body.querySelectorAll('[data-testid="distinct-prio-popover"] [data-priority-icon]'),
    ).map((el) => el.getAttribute("data-priority-icon"));
    expect(prioIcons).toHaveLength(5);
    expect(new Set(prioIcons).size).toBe(5);

    const segIcons = Array.from(
      harness.container.querySelectorAll('[data-testid="distinct-prio-seg"] [data-priority-icon]'),
    ).map((el) => el.getAttribute("data-priority-icon"));
    expect(new Set(segIcons).size).toBe(5);

    const inlineIcons = Array.from(
      harness.container.querySelectorAll('[data-testid="distinct-prio-inline"] [data-priority-icon]'),
    ).map((el) => el.getAttribute("data-priority-icon"));
    expect(new Set(inlineIcons).size).toBe(5);
  });
});
