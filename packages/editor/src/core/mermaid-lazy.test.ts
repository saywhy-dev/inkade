import { beforeAll, describe, expect, mock, test } from "bun:test";
import { installEditorDomEnv } from "../test-utils/dom-env.ts";

let renderCount = 0;

beforeAll(async () => {
  await mock.module("mermaid", () => ({
    default: {
      initialize: () => {},
      render: (id: string, chart: string) => {
        renderCount += 1;
        return Promise.resolve({
          svg: `<svg id="${id}" viewBox="0 0 10 10"><text>${chart}</text></svg>`,
        });
      },
    },
  }));
});

describe("renderMermaidDiagram dynamic loading", () => {
  test("imports Mermaid on first render, sanitizes output and reuses the cached module", async () => {
    const env = installEditorDomEnv();
    const { renderMermaidDiagram } = await import("./mermaid-theme.ts");
    try {
      const light = await renderMermaidDiagram("lazy-mermaid-1", "graph TD;A-->B;", "light");
      expect(renderCount).toBe(1);
      expect(light).toContain("<svg");
      expect(light).toContain('id="lazy-mermaid-1"');
      expect(light).toContain("A--&gt;B;");

      const dark = await renderMermaidDiagram("lazy-mermaid-2", "graph TD;A-->C;", "dark");
      expect(renderCount).toBe(2);
      expect(dark).toContain('id="lazy-mermaid-2"');
    } finally {
      env.cleanup();
    }
  });
});
