import { describe, expect, test } from "bun:test";
import { initInkadeI18n, t } from "@inkade/i18n";
import {
  buildContextPackExportFilename,
  composeContextPackExportMarkdown,
  CONTEXT_PACK_PROMPT_TEMPLATES,
  resolveContextPackPrompt,
} from "./export-format.ts";

initInkadeI18n("zh-CN");

const RENDERED_PACK = "# Context Pack\n\n## 文档：架构笔记\n\n正文内容。";

describe("context pack export prompt templates", () => {
  test("ships exactly the five server-supported presets in a stable order", () => {
    expect(CONTEXT_PACK_PROMPT_TEMPLATES.map((template) => template.id)).toEqual([
      "none",
      "compare_matrix",
      "consensus_gaps",
      "deep_synthesis",
      "action_plan",
    ]);
    expect(CONTEXT_PACK_PROMPT_TEMPLATES[0]?.promptKey).toBeNull();
    for (const template of CONTEXT_PACK_PROMPT_TEMPLATES.slice(1)) {
      expect(template.promptKey).not.toBeNull();
      expect(resolveContextPackPrompt(template.id, t).length).toBeGreaterThan(0);
    }
  });

  test("`none` keeps the rendered markdown untouched instead of injecting hidden instructions", () => {
    expect(resolveContextPackPrompt("none", t)).toBe("");
    expect(composeContextPackExportMarkdown({ markdown: RENDERED_PACK, preset: "none", t })).toBe(
      `${RENDERED_PACK}\n`,
    );
  });

  test("a prompt preset is prepended above a fenced separator so the external AI sees it first", () => {
    const composed = composeContextPackExportMarkdown({
      markdown: RENDERED_PACK,
      preset: "compare_matrix",
      t,
    });
    const prompt = resolveContextPackPrompt("compare_matrix", t);
    expect(composed.startsWith(`${prompt}\n\n---\n\n`)).toBe(true);
    expect(composed.endsWith(`${RENDERED_PACK}\n`)).toBe(true);
    expect(composed.indexOf(prompt)).toBeLessThan(composed.indexOf("## 文档：架构笔记"));
  });

  test("every preset produces a distinct prompt and empty renders stay empty", () => {
    const prompts = new Set(
      CONTEXT_PACK_PROMPT_TEMPLATES.map((template) => resolveContextPackPrompt(template.id, t)),
    );
    expect(prompts.size).toBe(CONTEXT_PACK_PROMPT_TEMPLATES.length);
    expect(composeContextPackExportMarkdown({ markdown: "   ", preset: "action_plan", t })).toBe("");
  });
});

describe("buildContextPackExportFilename", () => {
  test("derives a filesystem-safe .md name and keeps CJK titles readable", () => {
    expect(buildContextPackExportFilename("Research Space")).toBe("context-pack-research-space.md");
    expect(buildContextPackExportFilename("研究 / 空间: 2026")).toBe("context-pack-研究-空间-2026.md");
    expect(buildContextPackExportFilename("   ")).toBe("context-pack.md");
    expect(buildContextPackExportFilename("///")).toBe("context-pack.md");
  });

  test("caps pathological titles so the download name stays portable", () => {
    const long = "a".repeat(200);
    expect(buildContextPackExportFilename(long).length).toBeLessThanOrEqual("context-pack-".length + 60 + ".md".length);
  });
});
