import { describe, expect, test } from "bun:test";
import * as ts from "typescript";
import {
  loadMobileEditorVirtualModule,
  resolveMobileEditorVirtualId,
  type MobileEditorVirtualIds,
} from "./mobile-editor-vite-shims.ts";

const VIRTUAL_IDS: MobileEditorVirtualIds = {
  omittedShiki: "\0mobile:omitted-shiki",
  noopSkin: "\0mobile:noop-skin",
  noopSketchRuntime: "\0mobile:noop-sketch",
  noopReaderMarginalia: "\0mobile:noop-marginalia",
  omittedMermaidLayout: "\0mobile:omitted-mermaid-layout",
  omittedMermaidDiagram: "\0mobile:omitted-mermaid-diagram",
  noopTaskEmbed: "\0mobile:noop-task-embed",
};

describe("mobile-editor-vite-shims", () => {
  test("resolveMobileEditorVirtualId keeps core Shiki languages and strips heavy non-mobile targets", () => {
    expect(resolveMobileEditorVirtualId("shiki/langs/typescript.mjs", undefined, VIRTUAL_IDS)).toBeNull();
    expect(resolveMobileEditorVirtualId("@shikijs/langs/python.mjs", undefined, VIRTUAL_IDS)).toBeNull();
    expect(resolveMobileEditorVirtualId("shiki/langs/coq.mjs", undefined, VIRTUAL_IDS)).toBe(
      VIRTUAL_IDS.omittedShiki,
    );

    expect(
      resolveMobileEditorVirtualId(
        "./skins/linear.css",
        "/repo/packages/ui/src/control-ui/skin-loader.ts",
        VIRTUAL_IDS,
      ),
    ).toBe(VIRTUAL_IDS.noopSkin);

    expect(
      resolveMobileEditorVirtualId(
        "./sketch-stroke-runtime.ts",
        "/repo/packages/ui/src/foo.tsx",
        VIRTUAL_IDS,
      ),
    ).toBe(VIRTUAL_IDS.noopSketchRuntime);

    expect(
      resolveMobileEditorVirtualId("./article-reader/ReaderMarginaliaSlot.tsx", undefined, VIRTUAL_IDS),
    ).toBe(VIRTUAL_IDS.noopReaderMarginalia);

    expect(resolveMobileEditorVirtualId("@inkade/editor/task-embed", undefined, VIRTUAL_IDS)).toBe(
      VIRTUAL_IDS.noopTaskEmbed,
    );
    expect(
      resolveMobileEditorVirtualId("../task-embed/InkadeTaskBlock.tsx", undefined, VIRTUAL_IDS),
    ).toBe(VIRTUAL_IDS.noopTaskEmbed);
    expect(
      resolveMobileEditorVirtualId(
        "./task-embed/inkade-task-node-spec.ts",
        undefined,
        VIRTUAL_IDS,
      ),
    ).toBeNull();

    expect(
      resolveMobileEditorVirtualId(
        "./cose-bilkent-1234.mjs",
        "/repo/node_modules/mermaid/dist/mermaid.core.mjs",
        VIRTUAL_IDS,
      ),
    ).toBe(VIRTUAL_IDS.omittedMermaidLayout);

    expect(
      resolveMobileEditorVirtualId(
        "./sankeyDiagram-abcd.mjs",
        "/repo/node_modules/mermaid/dist/mermaid.core.mjs",
        VIRTUAL_IDS,
      ),
    ).toBe(VIRTUAL_IDS.omittedMermaidDiagram);

    expect(resolveMobileEditorVirtualId("react", "/repo/apps/web/src/main.tsx", VIRTUAL_IDS)).toBeNull();
  });

  test("loadMobileEditorVirtualModule emits syntactically valid lightweight shims for every virtual target", () => {
    expect(loadMobileEditorVirtualModule("unknown", VIRTUAL_IDS)).toBeNull();
    expect(loadMobileEditorVirtualModule(VIRTUAL_IDS.omittedShiki, VIRTUAL_IDS)).toContain(
      "Shiki grammar omitted",
    );
    expect(loadMobileEditorVirtualModule(VIRTUAL_IDS.noopSkin, VIRTUAL_IDS)).toBe("export {};");
    expect(loadMobileEditorVirtualModule(VIRTUAL_IDS.noopSketchRuntime, VIRTUAL_IDS)).toContain(
      "SketchStrokeRuntime",
    );
    expect(loadMobileEditorVirtualModule(VIRTUAL_IDS.noopReaderMarginalia, VIRTUAL_IDS)).toContain(
      "ReaderInlineMarginaliaLayer",
    );
    expect(loadMobileEditorVirtualModule(VIRTUAL_IDS.omittedMermaidLayout, VIRTUAL_IDS)).toContain(
      "cose-bilkent",
    );
    expect(loadMobileEditorVirtualModule(VIRTUAL_IDS.omittedMermaidDiagram, VIRTUAL_IDS)).toContain(
      "Exotic Mermaid diagram omitted",
    );

    const taskEmbedCode = loadMobileEditorVirtualModule(VIRTUAL_IDS.noopTaskEmbed, VIRTUAL_IDS);
    expect(taskEmbedCode).not.toBeNull();
    expect(taskEmbedCode).toContain('import { inkadeTaskNodeSpec } from "./task-embed/inkade-task-node-spec.ts";');
    expect(taskEmbedCode).toContain("...inkadeTaskNodeSpec");
    expect(taskEmbedCode).not.toContain("chooseTaskFallbackFence");
    expect(taskEmbedCode).not.toContain("parseInkadeTaskPayload");
    expect(taskEmbedCode).toContain("export function InkadeTaskBlock");
    expect(taskEmbedCode).toContain("export const InkadeTaskExtension");
    expect(taskEmbedCode).toContain("export function createInkadeTaskExtension");
    expect(taskEmbedCode).toContain("export async function promoteChecklistItemToTask");

    const parsed = ts.createSourceFile(
      "noop-task-embed.js",
      taskEmbedCode!,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    expect((parsed as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics ?? []).toEqual([]);
  });
});
