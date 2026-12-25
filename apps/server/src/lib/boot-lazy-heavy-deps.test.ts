import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import { renderGardenMarkdownToHtml } from "./garden-export/index.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");

const FORBIDDEN_BOOT_CACHE_NEEDLES = [
  "unpdf",
  "shiki",
  "/docx/export",
  "/mcp/http-handler",
  "chrono-node",
  "/@ai-sdk/",
  "/node_modules/ai/",
  "gpt-tokenizer",
] as const;

interface BootCacheReport {
  readonly totalModules: number;
  readonly hits: Readonly<Record<string, readonly string[]>>;
}

async function runInCleanSubprocess<T>(script: string): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "inkade-boot-lazy-"));
  const stdoutPath = join(tempDir, "stdout.txt");
  const stderrPath = join(tempDir, "stderr.txt");
  try {
    // Redirect stdio to files: Bun 1.3.14 can return 0 bytes from `stdout: "pipe"` after JSDOM tests in the same worker.
    const proc = Bun.spawnSync([process.execPath, "-e", script], {
      cwd: REPO_ROOT,
      stdout: Bun.file(stdoutPath),
      stderr: Bun.file(stderrPath),
    });
    const stderr = await Bun.file(stderrPath).text();
    expect(proc.exitCode, `subprocess failed (exit=${proc.exitCode}): ${stderr}`).toBe(0);
    const stdout = await Bun.file(stdoutPath).text();
    return JSON.parse(stdout) as T;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("boot lazy heavy dependencies", () => {
  test("importing app.ts loads zero heavy optional dependencies into require.cache", async () => {
    const script = `
      await import("./apps/server/src/app.ts");
      const keys = Object.keys(require.cache);
      const needles = ${JSON.stringify(FORBIDDEN_BOOT_CACHE_NEEDLES)};
      const hits = Object.fromEntries(needles.map((needle) => [needle, keys.filter((k) => k.includes(needle))]));
      console.log(JSON.stringify({ totalModules: keys.length, hits }));
    `;
    const report = await runInCleanSubprocess<BootCacheReport>(script);
    expect(report.totalModules).toBeGreaterThan(0);
    for (const needle of FORBIDDEN_BOOT_CACHE_NEEDLES) {
      expect(report.hits[needle], `unexpected boot require.cache hit for "${needle}"`).toEqual([]);
    }
  });

  test("renderGardenMarkdownToHtml highlights ts concurrently via lazy shiki/core and falls back cleanly for unknown/text/mermaid", async () => {
    const tsMd = [
      "```ts",
      "export const gardenReady: boolean = true;",
      "```",
    ].join("\n");
    const [firstHtml, secondHtml] = await Promise.all([
      renderGardenMarkdownToHtml(tsMd),
      renderGardenMarkdownToHtml(tsMd),
    ]);

    for (const html of [firstHtml, secondHtml]) {
      expect(html).toContain('class="shiki');
      expect(html).toContain("--shiki-dark:");
      expect(html).toContain("gardenReady");
      expect(html).toContain("<span");
    }
    expect(firstHtml).toBe(secondHtml);

    const fallbackMd = [
      "```nonexistentlang",
      "plain unknown code <tag>",
      "```",
      "",
      "```text",
      "plain text block",
      "```",
      "",
      "```mermaid",
      "graph TD; A-->B;",
      "```",
    ].join("\n");
    const fallbackHtml = await renderGardenMarkdownToHtml(fallbackMd);
    expect(fallbackHtml).not.toContain('class="shiki');
    expect(fallbackHtml).toContain('<code class="language-nonexistentlang">');
    expect(fallbackHtml).toContain("plain unknown code &#x3C;tag>");
    expect(fallbackHtml).toContain('<code class="language-text">');
    expect(fallbackHtml).toContain("plain text block");
    expect(fallbackHtml).toContain('<code class="language-mermaid">');
  });

  test("renderGardenMarkdownToHtml skips loading shiki packages for text/plaintext/mermaid fences", async () => {
    const script = `
      const { renderGardenMarkdownToHtml } = await import("./apps/server/src/lib/garden-export/index.ts");
      const html = await renderGardenMarkdownToHtml("\`\`\`text\\nworld\\n\`\`\`\\n\\n\`\`\`plaintext\\nplain\\n\`\`\`\\n\\n\`\`\`mermaid\\ngraph TD\\n\`\`\`");
      const keys = Object.keys(require.cache);
      console.log(JSON.stringify({
        hasShikiClass: html.includes('class="shiki'),
        shikiHits: keys.filter((k) => k.includes("node_modules") && k.includes("shiki")),
      }));
    `;
    const result = await runInCleanSubprocess<{ hasShikiClass: boolean; shikiHits: string[] }>(script);
    expect(result.hasShikiClass).toBe(false);
    expect(result.shikiHits).toEqual([]);
  });

  test("unknown language fence falls back without loading shiki/core or grammar packages", async () => {
    const script = `
      const { renderGardenMarkdownToHtml } = await import("./apps/server/src/lib/garden-export/index.ts");
      const html = await renderGardenMarkdownToHtml("\`\`\`unknownlang\\nhello\\n\`\`\`");
      const keys = Object.keys(require.cache);
      console.log(JSON.stringify({
        hasShikiClass: html.includes('class="shiki'),
        heavyHits: keys.filter((k) => k.includes("node_modules") && (k.includes("@shikijs/langs") || k.includes("shiki/dist/core") || k.includes("shiki/dist/index"))),
      }));
    `;
    const result = await runInCleanSubprocess<{ hasShikiClass: boolean; heavyHits: string[] }>(script);
    expect(result.hasShikiClass).toBe(false);
    expect(result.heavyHits).toEqual([]);
  });
});
