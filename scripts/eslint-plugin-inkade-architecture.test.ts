import tsParser from "@typescript-eslint/parser";
import { describe, expect, it } from "bun:test";
import { ESLint } from "eslint";
import { inkadeArchitecturePlugin } from "./eslint-plugins/architecture/index.ts";
import { inkadeI18nPlugin } from "./eslint-plugins/i18n.ts";

function createTestLinter(ruleName: string, ruleConfig: unknown = "error"): ESLint {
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
          "inkade-i18n": inkadeI18nPlugin as never,
        },
        rules: {
          [ruleName]: ruleConfig as never,
        },
      },
    ],
  });
}

async function lintSnippet(
  ruleName: string,
  code: string,
  filePath: string,
  ruleConfig: unknown = "error",
): Promise<readonly string[]> {
  const linter = createTestLinter(ruleName, ruleConfig);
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

  it("enforces no-canvas-width-on-split across direct, sibling cn(), and MasterListPane ancestors without false positives on viewport clamps", async () => {
    const directViolation = await lintSnippet(
      "inkade-arch/no-canvas-width-on-split",
      `export function View({ canvasWidth }: { canvasWidth: string }) { return <div className={canvasWidth === "centered" ? "mx-auto max-w-[1280px]" : "max-w-none"} />; }\n`,
      "apps/web/src/features/threads/BadView.tsx",
    );
    expect(directViolation.length).toBeGreaterThan(0);

    const siblingCnViolation = await lintSnippet(
      "inkade-arch/no-canvas-width-on-split",
      `export function View({ canvasWidth }: { canvasWidth: string }) { return <div className={cn("mx-auto max-w-[960px]", canvasWidth === "centered" ? "block" : "hidden")} />; }\n`,
      "apps/web/src/features/threads/BadCnView.tsx",
    );
    expect(siblingCnViolation.length).toBeGreaterThan(0);

    const masterListBadAncestor = await lintSnippet(
      "inkade-arch/no-canvas-width-on-split",
      `export function View() { return <div className="mx-auto max-w-[1280px]"><MasterListPane /></div>; }\n`,
      "apps/web/src/features/threads/BadSplit.tsx",
    );
    expect(masterListBadAncestor.length).toBe(1);

    const masterListViewportClampOk = await lintSnippet(
      "inkade-arch/no-canvas-width-on-split",
      `export function View() { return <div className="max-w-[calc(100vw-24px)]"><MasterListPane /></div>; }\n`,
      "apps/web/src/features/threads/ValidSplit.tsx",
    );
    expect(masterListViewportClampOk).toEqual([]);
  });

  it("enforces no-segmented-data-checked on SegmentedControlItem for both data-checked and data-pressed", async () => {
    const bad = await lintSnippet(
      "inkade-arch/no-segmented-data-checked",
      `export function Tabs() { return <SegmentedControlItem data-checked="" />; }\n`,
      "apps/web/src/pages/settings/BadSeg.tsx",
    );
    expect(bad.length).toBe(1);

    const badPressed = await lintSnippet(
      "inkade-arch/no-segmented-data-checked",
      `export function Tabs() { return <SegmentedControlItem data-pressed={true} />; }\n`,
      "apps/web/src/pages/settings/BadSegPressed.tsx",
    );
    expect(badPressed.length).toBe(1);

    const good = await lintSnippet(
      "inkade-arch/no-segmented-data-checked",
      `export function Tabs() { return <SegmentedControlItem pressed={true} />; }\n`,
      "apps/web/src/pages/settings/GoodSeg.tsx",
    );
    expect(good).toEqual([]);
  });

  it("enforces no-unstable-react-table-data on useReactTable calls", async () => {
    const inlineSpread = await lintSnippet(
      "inkade-arch/no-unstable-react-table-data",
      `export function T({ rows, cols }: any) { return useReactTable({ data: [...rows], columns: cols, autoResetPageIndex: false }); }\n`,
      "packages/editor/src/core/blocks/BadTable.tsx",
    );
    expect(inlineSpread.length).toBe(1);
    expect(inlineSpread[0]).toContain("useMemo-stabilized");

    const fallbackArray = await lintSnippet(
      "inkade-arch/no-unstable-react-table-data",
      `export function T({ rows, cols }: any) { return useReactTable({ data: rows ?? [], columns: cols, autoResetPageIndex: false }); }\n`,
      "packages/editor/src/core/blocks/BadFallback.tsx",
    );
    expect(fallbackArray.length).toBe(1);

    const missingAutoReset = await lintSnippet(
      "inkade-arch/no-unstable-react-table-data",
      `export function T({ rows, cols }: any) { return useReactTable({ data: rows, columns: cols }); }\n`,
      "packages/editor/src/core/blocks/MissingAutoReset.tsx",
    );
    expect(missingAutoReset.length).toBe(1);
    expect(missingAutoReset[0]).toContain("autoResetPageIndex: false");

    const valid = await lintSnippet(
      "inkade-arch/no-unstable-react-table-data",
      `export function T({ rows, cols }: any) { return useReactTable({ data: rows, columns: cols, autoResetPageIndex: false }); }\n`,
      "packages/editor/src/core/blocks/GoodTable.tsx",
    );
    expect(valid).toEqual([]);
  });

  it("enforces no-unhandled-mutate-async on void mutateAsync chains", async () => {
    const unhandled = await lintSnippet(
      "inkade-arch/no-unhandled-mutate-async",
      `export function run(m: any) { void m.mutateAsync({ id: 1 }); }\n`,
      "apps/web/src/features/tasks/Bad.tsx",
    );
    expect(unhandled.length).toBe(1);

    const caught = await lintSnippet(
      "inkade-arch/no-unhandled-mutate-async",
      `export function run(m: any) { void m.mutateAsync({ id: 1 }).catch(() => undefined); }\n`,
      "apps/web/src/features/tasks/Good.tsx",
    );
    expect(caught).toEqual([]);

    const mutateCall = await lintSnippet(
      "inkade-arch/no-unhandled-mutate-async",
      `export function run(m: any) { m.mutate({ id: 1 }); }\n`,
      "apps/web/src/features/tasks/GoodMutate.tsx",
    );
    expect(mutateCall).toEqual([]);
  });

  it("enforces no-inline-debounce-callback for inline arrow/function expressions while allowing stable references", async () => {
    const inlineArrow = await lintSnippet(
      "inkade-arch/no-inline-debounce-callback",
      `export function C() { const save = useDebounceCallback(() => run(), 350); return save; }\n`,
      "apps/web/src/features/docs/BadDebounce.tsx",
    );
    expect(inlineArrow.length).toBe(1);
    expect(inlineArrow[0]).toContain("useCallback");

    const inlineFunction = await lintSnippet(
      "inkade-arch/no-inline-debounce-callback",
      `export function C() { const save = useDebounceCallback(function () { run(); }, 350); return save; }\n`,
      "packages/editor/src/article/BadDebounce.ts",
    );
    expect(inlineFunction.length).toBe(1);

    const stableCallback = await lintSnippet(
      "inkade-arch/no-inline-debounce-callback",
      `export function C() { const run = useCallback(() => save(), []); const debounced = useDebounceCallback(run, 350); return debounced; }\n`,
      "apps/web/src/features/docs/GoodDebounce.tsx",
    );
    expect(stableCallback).toEqual([]);

    const unrelatedCall = await lintSnippet(
      "inkade-arch/no-inline-debounce-callback",
      `export function C() { return useDebounce(() => 1, 350); }\n`,
      "apps/web/src/features/docs/OtherHook.tsx",
    );
    expect(unrelatedCall).toEqual([]);
  });

  it("enforces boundary rules: no-runtime-in-types-file, no-http-path-in-db, require-zod-route-params", async () => {
    expect(
      (await lintSnippet("inkade-arch/no-runtime-in-types-file", `export function helper() { return 1; }\n`, "packages/core/src/types/bad.ts")).length,
    ).toBe(1);
    expect(
      await lintSnippet("inkade-arch/no-runtime-in-types-file", `export type Shape = { readonly id: string };\n`, "packages/core/src/types/good.ts"),
    ).toEqual([]);

    expect(
      (await lintSnippet("inkade-arch/no-http-path-in-db", `export const p = "/api/v1/documents";\n`, "packages/db/src/bad.ts")).length,
    ).toBe(1);
    expect(
      await lintSnippet("inkade-arch/no-http-path-in-db", `export const p = "/api/v1/documents";\n`, "packages/sdk/src/good.ts"),
    ).toEqual([]);

    expect(
      (await lintSnippet("inkade-arch/require-zod-route-params", `app.get("/docs/:id", (c: any) => c.text("ok"));\n`, "apps/server/src/routes/v1/bad.ts")).length,
    ).toBe(1);
    expect(
      await lintSnippet("inkade-arch/require-zod-route-params", `app.get("/docs/:id", zValidate("param", schema), (c: any) => c.text("ok"));\n`, "apps/server/src/routes/v1/good.ts"),
    ).toEqual([]);
  });

  it("enforces React rules: no-render-ref-write and no-jsx-iife", async () => {
    expect(
      (await lintSnippet("inkade-arch/no-render-ref-write", `export function C({ v }: any) { const ref = useRef(v); ref.current = v; return null; }\n`, "apps/web/src/components/BadRef.tsx")).length,
    ).toBe(1);
    expect(
      await lintSnippet("inkade-arch/no-render-ref-write", `export function C({ v }: any) { const ref = useRef(v); useLayoutEffect(() => { ref.current = v; }); return null; }\n`, "apps/web/src/components/GoodRef.tsx"),
    ).toEqual([]);

    expect(
      (await lintSnippet("inkade-arch/no-jsx-iife", `export function C() { return <div>{(() => <span />)()}</div>; }\n`, "apps/web/src/components/BadIife.tsx")).length,
    ).toBe(1);
    expect(
      await lintSnippet("inkade-arch/no-jsx-iife", `export function C() { return <div>{items.map((x: string) => x)}</div>; }\n`, "apps/web/src/components/GoodJsx.tsx"),
    ).toEqual([]);
  });

  it("enforces hygiene & control-flow rules: sentinels, storage/undo, iso slice, clipper keys, silent catch, deep/nested ternary", async () => {
    expect(
      (await lintSnippet("inkade-arch/no-raw-sentinel-literals", `export const s = "__none__";\n`, "apps/clipper/src/ui/BadSentinel.tsx")).length,
    ).toBe(1);
    expect(
      await lintSnippet("inkade-arch/no-raw-sentinel-literals", `export const s = "__none__";\n`, "packages/ui/src/composites/optional-select.tsx"),
    ).toEqual([]);

    expect(
      (await lintSnippet("inkade-arch/no-raw-storage-or-undo", `import { pushUndo } from "../../lib/undo";\nlocalStorage.getItem("k");\n`, "apps/web/src/features/tasks/BadStorage.tsx")).length,
    ).toBe(2);
    expect(
      await lintSnippet("inkade-arch/no-raw-storage-or-undo", `export const v = localStorage.getItem("k");\n`, "apps/web/src/lib/storage.ts"),
    ).toEqual([]);

    expect(
      (await lintSnippet("inkade-arch/no-inline-iso-slice", `export const d = new Date().toISOString().slice(0, 10) + isoDate.slice(0, 10);\n`, "apps/web/src/features/daily/BadDate.tsx")).length,
    ).toBe(2);
    expect(
      (await lintSnippet("inkade-arch/no-inline-iso-slice", `export const d = new Date().toISOString().slice(0, 10);\n`, "apps/mobile/app/BadDate.tsx")).length,
    ).toBe(1);
    expect(
      await lintSnippet("inkade-arch/no-inline-iso-slice", `export const b = audit.batchId.slice(0, 10);\n`, "apps/web/src/features/docs/GoodSlice.tsx"),
    ).toEqual([]);

    expect(
      (await lintSnippet("inkade-arch/no-raw-clipper-keys", `export const k = "inkade:clipper:draft";\n`, "apps/clipper/src/ui/BadKey.tsx")).length,
    ).toBe(1);
    expect(
      await lintSnippet("inkade-arch/no-raw-clipper-keys", `export const k = "inkade:clipper:draft";\n`, "apps/clipper/src/shared/storage/area.ts"),
    ).toEqual([]);

    expect(
      (await lintSnippet("inkade-arch/no-silent-catch", `try { a(); } catch {}\np.catch(() => {});\n`, "apps/web/src/lib/BadCatch.ts")).length,
    ).toBe(2);
    expect(
      await lintSnippet("inkade-arch/no-silent-catch", `try { a(); } catch { /* intentional noop */ }\np.catch(() => { /* best effort */ });\n`, "apps/web/src/lib/GoodCatch.ts"),
    ).toEqual([]);

    expect(
      (await lintSnippet("inkade-arch/no-deep-ternary", `export const x = (a: number) => a === 1 ? 1 : a === 2 ? 2 : a === 3 ? 3 : a === 4 ? 4 : 5;\n`, "apps/web/src/lib/Deep.ts")).length,
    ).toBe(1);
    expect(
      await lintSnippet("inkade-arch/no-deep-ternary", `export const x = (a: number) => a === 1 ? 1 : a === 2 ? 2 : a === 3 ? 3 : 4;\n`, "apps/web/src/lib/Shallow.ts"),
    ).toEqual([]);
    expect(
      (await lintSnippet("no-nested-ternary", `export const x = (a: number) => a === 1 ? 1 : a === 2 ? 2 : 3;\n`, "scripts/Sample.ts")).length,
    ).toBe(1);
  });

  it("enforces upgraded inkade-i18n JSXText, React Native accessibility attributes, and toast/notifier literals", async () => {
    const violations = await lintSnippet(
      "inkade-i18n/no-hardcoded-ui-string",
      `export function Demo({ t }: any) {
  showToast({ message: "Saved item" });
  inkadeNotifier.withUndo({ title: "Removed item", description: "Undo deletion" });
  return (
    <View accessibilityLabel="Close sheet" accessibilityHint="Dismisses panel" holdingLabel="Syncing">
      <button>Save changes</button>
      <code>/mcp</code>
      <Kbd>Esc</Kbd>
      <span>{t("ok")}</span>
    </View>
  );
}\n`,
      "apps/mobile/src/Demo.tsx",
    );
    expect(violations).toHaveLength(7);
  });

  it("blocks new bilingual copy branches and labelZh/labelEn bypass fields while keeping language switchers clean", async () => {
    const bilingualBranch = await lintSnippet(
      "inkade-i18n/no-hardcoded-ui-string",
      `export function Label({ locale }: { locale: string }) {
  return <span>{locale === "zh" ? "保存草稿" : "Save draft"}</span>;
}\n`,
      "apps/web/src/features/shell/BadLocaleBranch.tsx",
    );
    expect(bilingualBranch.filter((v) => v.includes("Bilingual branch on locale"))).toHaveLength(2);
    expect(bilingualBranch.some((v) => v.includes("保存草稿"))).toBe(true);

    const bypassField = await lintSnippet(
      "inkade-i18n/no-hardcoded-ui-string",
      `export const catalog = [{ labelZh: "保存", labelEn: "Save" }];\nexport interface Entry { readonly descZh: string; readonly descEn: string; }\n`,
      "packages/ui/src/labels/BadBypass.ts",
    );
    expect(bypassField.map((v) => v.split(":")[0])).toEqual([
      "inkade-i18n/no-hardcoded-ui-string",
      "inkade-i18n/no-hardcoded-ui-string",
      "inkade-i18n/no-hardcoded-ui-string",
      "inkade-i18n/no-hardcoded-ui-string",
    ]);
    expect(bypassField.every((v) => v.includes("Bilingual bypass field"))).toBe(true);

    // A language switcher only swaps locale tags — no UI copy fork.
    expect(
      await lintSnippet(
        "inkade-i18n/no-hardcoded-ui-string",
        `export function useSwitch(locale: string) { return locale === "zh-CN" ? "en-US" : "zh-CN"; }\n`,
        "apps/clipper/src/ui/popup/useLocaleSwitch.ts",
      ),
    ).toEqual([]);

    // The Liquid template catalog migrated to @inkade/i18n: no path is exempt any more.
    expect(
      await lintSnippet(
        "inkade-i18n/no-hardcoded-ui-string",
        `export const filters = [{ descZh: "去除空白", descEn: "Trim whitespace" }];\n`,
        "packages/editor/src/template/template-catalog.ts",
      ),
    ).toHaveLength(2);
  });

  it("blocks unstable effect/bridge dependency arrays (OPT-03) without flagging stable deps", async () => {
    const unstable = await lintSnippet(
      "inkade-arch/no-inline-debounce-callback",
      `export function useBridge({ onReady }: { onReady: () => void }) {
  useEffect(() => { onReady(); }, [() => onReady()]);
  useEffect(() => { onReady(); }, [{ channel: "inkade" }]);
  return null;
}\n`,
      "apps/web/src/features/mobile-editor/useBridgeHandshake.ts",
    );
    expect(unstable).toHaveLength(2);
    expect(unstable.every((v) => v.includes("is re-created every render"))).toBe(true);

    expect(
      await lintSnippet(
        "inkade-arch/no-inline-debounce-callback",
        `export function useBridge({ channel, onReady }: { channel: string; onReady: () => void }) {
  useEffect(() => { onReady(); }, [channel, onReady]);
  return null;
}\n`,
        "apps/web/src/features/mobile-editor/useBridgeHandshake.ts",
      ),
    ).toEqual([]);
  });

  it("enforces no-memory-pagination on server services while allowing SQL pagination and configured legacyAllowlist", async () => {
    const mathMaxViolation = await lintSnippet(
      "inkade-arch/no-memory-pagination",
      `export class FeedService {
  async list(repo: any, query: { limit: number }) {
    const items = await repo.find({ limit: Math.max(1000, query.limit * 10) });
    return items.slice(0, query.limit);
  }
}\n`,
      "apps/server/src/services/bad-feed-service.ts",
    );
    expect(mathMaxViolation).toHaveLength(1);
    expect(mathMaxViolation[0]).toContain("no-memory-pagination");

    const literalOverFetch = await lintSnippet(
      "inkade-arch/no-memory-pagination",
      `export async function listTasks(repo: any, pageSize: number) {
  const rows = await repo.find({ limit: 500 });
  return rows.slice(0, pageSize);
}\n`,
      "apps/server/src/services/bad-task-service.ts",
    );
    expect(literalOverFetch).toHaveLength(1);

    // Normal SQL pagination without over-fetch + slice passes cleanly
    const cleanSqlPagination = await lintSnippet(
      "inkade-arch/no-memory-pagination",
      `export async function listTasks(repo: any, query: { limit: number }) {
  const rows = await repo.find({ limit: query.limit + 1 });
  return rows.length > query.limit ? rows.slice(0, query.limit) : rows;
}\n`,
      "apps/server/src/services/good-task-service.ts",
    );
    expect(cleanSqlPagination).toEqual([]);

    // Non-service files and test files are excluded; allowlisted inbox-feed-service passes when configured
    const allowlisted = await lintSnippet(
      "inkade-arch/no-memory-pagination",
      `export class InboxFeedService {
  async getInboxFeed(repo: any, query: { limit: number }) {
    const rows = await repo.find({ limit: Math.max(1000, query.limit * 10) });
    return rows.slice(0, query.limit);
  }
}\n`,
      "apps/server/src/services/inbox-feed-service.ts",
      ["error", { legacyAllowlist: ["apps/server/src/services/inbox-feed-service.ts"] }],
    );
    expect(allowlisted).toEqual([]);
  });
});
