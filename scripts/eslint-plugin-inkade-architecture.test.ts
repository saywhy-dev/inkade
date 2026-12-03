import tsParser from "@typescript-eslint/parser";
import { describe, expect, it } from "bun:test";
import { ESLint } from "eslint";
import { inkadeArchitecturePlugin } from "./eslint-plugin-inkade-architecture.mjs";

function createTestLinter(ruleName: string): ESLint {
  return new ESLint({
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.{ts,tsx}"],
        languageOptions: {
          parser: tsParser,
          parserOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            ecmaFeatures: { jsx: true },
          },
        },
        plugins: {
          "inkade-arch": inkadeArchitecturePlugin as never,
        },
        rules: {
          [ruleName]: "error",
        },
      },
    ],
  });
}

async function lintSnippet(
  ruleName: string,
  code: string,
  filePath: string,
): Promise<readonly string[]> {
  const linter = createTestLinter(ruleName);
  const results = await linter.lintText(code, { filePath });
  return results.flatMap((res) =>
    res.messages.map((msg) => `${msg.ruleId ?? "unknown"}: ${msg.message}`),
  );
}

describe("eslint-plugin-inkade-architecture", () => {
  it("flags pure re-export shims outside entrypoints while allowing canonical index exports", async () => {
    const invalid = await lintSnippet(
      "inkade-arch/no-reexport-shim",
      `export { WorkspaceBadge } from "./WorkspaceBadge.tsx";\n`,
      "packages/views/src/components/WorkspaceBadgeShim.tsx",
    );
    expect(invalid.length).toBe(1);

    const validIndex = await lintSnippet(
      "inkade-arch/no-reexport-shim",
      `export { WorkspaceBadge } from "./WorkspaceBadge.tsx";\n`,
      "packages/views/src/components/index.ts",
    );
    expect(validIndex).toEqual([]);
  });

  it("forbids barClass and priority border-l stripes in task/card views while allowing quote & indent hairlines", async () => {
    const barPropInvalid = await lintSnippet(
      "inkade-arch/no-priority-left-stripe",
      `export const PRIORITY_STYLE = { barClass: "bg-red-500" };\n`,
      "packages/views/src/components/TaskItemCard.tsx",
    );
    expect(barPropInvalid.length).toBe(1);

    const barAccessInvalid = await lintSnippet(
      "inkade-arch/no-priority-left-stripe",
      `export function readBar(x: { barClass?: string }) { return x.barClass; }\n`,
      "packages/views/src/components/TaskItemCard.tsx",
    );
    expect(barAccessInvalid.length).toBe(1);

    const borderClassInvalid = await lintSnippet(
      "inkade-arch/no-priority-left-stripe",
      `export function Row() { return <div className="border-l-4 border-amber-500 px-3" />; }\n`,
      "packages/views/src/components/TaskItemCard.tsx",
    );
    expect(borderClassInvalid.length).toBe(1);

    const indentGuideValid = await lintSnippet(
      "inkade-arch/no-priority-left-stripe",
      `export function Subtasks() { return <div className="mt-2 border-l-2 border-border/70 pl-3" />; }\n`,
      "packages/views/src/components/TaskItemCard.tsx",
    );
    expect(indentGuideValid).toEqual([]);

    const blockquoteValid = await lintSnippet(
      "inkade-arch/no-priority-left-stripe",
      `export function QuoteCard() { return <blockquote className="border-l-2 border-primary/40 pl-2">Quote</blockquote>; }\n`,
      "packages/views/src/components/ThreadCard.tsx",
    );
    expect(blockquoteValid).toEqual([]);
  });

  it("forbids NumberTicker in header/toolbar/sidebar files while allowing it in metric cards", async () => {
    const headerInvalid = await lintSnippet(
      "inkade-arch/no-toolbar-odometer",
      `import { NumberTicker } from "@inkade/ui";\nexport function TasksHeaderBar() { return <NumberTicker value={12} />; }\n`,
      "packages/views/src/views/tasks/TasksHeaderBar.tsx",
    );
    expect(headerInvalid.length).toBe(2);

    const sidebarInvalid = await lintSnippet(
      "inkade-arch/no-toolbar-odometer",
      `export function AppSidebar({ Cmp }: { Cmp: never }) { void Cmp; return <NumberTicker value={4} />; }\n`,
      "apps/web/src/components/AppSidebar.tsx",
    );
    expect(sidebarInvalid.length).toBe(1);

    const dashboardValid = await lintSnippet(
      "inkade-arch/no-toolbar-odometer",
      `import { NumberTicker } from "@inkade/ui";\nexport function AnalyticsSummaryWidget() { return <NumberTicker value={42} />; }\n`,
      "packages/views/src/views/AnalyticsSummaryWidget.tsx",
    );
    expect(dashboardValid).toEqual([]);
  });
});
