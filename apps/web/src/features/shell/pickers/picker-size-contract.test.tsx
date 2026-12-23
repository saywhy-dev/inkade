import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asProjectId, asSpaceId } from "@inkade/core";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import {
  makeTestDoc,
  makeTestProject,
  makeTestSpace,
} from "../../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import { DocumentPicker } from "./DocumentPicker.tsx";
import { DocumentStatusPicker } from "./DocumentStatusPicker.tsx";
import { EnumOptionPicker } from "./EnumOptionPicker.tsx";
import { MemberPicker } from "./MemberPicker.tsx";
import { ProjectPicker } from "./ProjectPicker.tsx";
import { SpacePicker } from "./SpacePicker.tsx";
import { TaskPriorityPicker } from "./TaskPriorityPicker.tsx";

const FORBIDDEN_HEIGHT_OVERRIDE_RE = /(?<![A-Za-z0-9_-])(?:sm:)?h-[67](?![A-Za-z0-9_-])/;

function collectHeightOverrideViolations(root: ParentNode): string[] {
  const violations: string[] = [];
  for (const el of Array.from(root.querySelectorAll("[class]"))) {
    const cls = el.getAttribute("class") ?? "";
    const match = cls.match(FORBIDDEN_HEIGHT_OVERRIDE_RE);
    if (match) {
      const label = el.getAttribute("data-testid") ?? el.tagName.toLowerCase();
      violations.push(`${label} -> ${match[0]}`);
    }
  }
  return violations;
}

describe("picker-size-contract (A3.3)", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("renders domain picker triggers without hardcoded h-6 / h-7 / sm:h-7 overrides", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_contract"), name: "Contract" });
    const project = makeTestProject({
      id: asProjectId("prj_contract"),
      spaceId: space.id,
      name: "Contract Project",
      keyPrefix: "CTR",
    });
    const doc = makeTestDoc({
      id: asDocumentId("doc_contract"),
      spaceId: space.id,
      title: "Contract Doc",
    });

    rendered = await renderWithApp(
      <div className="flex flex-col gap-2">
        <SpacePicker onChange={() => {}} spaces={[space]} testId="sc-space" value={space.id} />
        <ProjectPicker onChange={() => {}} projects={[project]} testId="sc-project" value={project.id} />
        <MemberPicker members={[]} onChange={() => {}} testId="sc-member" value={null} />
        <DocumentPicker
          documents={[doc]}
          onChange={() => {}}
          spaces={[space]}
          testId="sc-doc"
          value={doc.id}
        />
        <DocumentStatusPicker onChange={() => {}} testId="sc-status" value="active" />
        <EnumOptionPicker
          onChange={() => {}}
          options={[{ value: "a", label: "Alpha" }]}
          testId="sc-enum"
          value="a"
        />
        <TaskPriorityPicker mode="popover" onChange={() => {}} testId="sc-priority" value="p2" />
      </div>,
      { container: harness.container },
    );

    expect(collectHeightOverrideViolations(harness.container)).toEqual([]);

    // All default domain pickers must bind the unified single-layer field surface contract
    // (never Button outline's darker border / transparent fill) so they match adjacent Inputs & Selects.
    for (const id of ["sc-space", "sc-project", "sc-member", "sc-doc", "sc-status", "sc-enum", "sc-priority"]) {
      const trigger = harness.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      expect(trigger, `${id} trigger should exist`).not.toBeNull();
      expect(trigger?.getAttribute("data-inkade-field")).toBe("surface");
      expect(trigger?.getAttribute("data-inkade-size")).toBe("xs");
      expect(trigger?.getAttribute("data-inkade-variant")).toBeNull();
    }
  });

  it("opens picker popovers without hardcoded h-6 / h-7 / sm:h-7 overrides", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_pop"), name: "Pop" });

    rendered = await renderWithApp(
      <SpacePicker onChange={() => {}} open spaces={[space]} testId="sc-space-open" value={space.id} />,
      { container: harness.container },
    );

    const popover = harness.document.body.querySelector<HTMLElement>(
      '[data-testid="sc-space-open-popover"]',
    );
    expect(popover).not.toBeNull();
    expect(collectHeightOverrideViolations(popover!)).toEqual([]);
  });
});
