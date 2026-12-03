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
      "apps/web/src/features/shell/WorkspaceBadgeShim.tsx",
    );
    expect(invalid.length).toBe(1);

    const validIndex = await lintSnippet(
      "inkade-arch/no-reexport-shim",
      `export { WorkspaceBadge } from "./WorkspaceBadge.tsx";\n`,
      "apps/web/src/features/shell/index.ts",
    );
    expect(validIndex).toEqual([]);
  });
});
