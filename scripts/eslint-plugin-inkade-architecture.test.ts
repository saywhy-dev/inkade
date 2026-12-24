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
      "apps/web/src/features/inbox/BadView.tsx",
    );
    expect(directViolation.length).toBeGreaterThan(0);

    const siblingCnViolation = await lintSnippet(
      "inkade-arch/no-canvas-width-on-split",
      `export function View({ canvasWidth }: { canvasWidth: string }) { return <div className={cn("mx-auto max-w-[960px]", canvasWidth === "centered" ? "block" : "hidden")} />; }\n`,
      "apps/web/src/features/inbox/BadCnView.tsx",
    );
    expect(siblingCnViolation.length).toBeGreaterThan(0);

    const masterListBadAncestor = await lintSnippet(
      "inkade-arch/no-canvas-width-on-split",
      `export function View() { return <div className="mx-auto max-w-[1280px]"><MasterListPane /></div>; }\n`,
      "apps/web/src/features/inbox/BadSplit.tsx",
    );
    expect(masterListBadAncestor.length).toBe(1);

    const masterListViewportClampOk = await lintSnippet(
      "inkade-arch/no-canvas-width-on-split",
      `export function View() { return <div className="max-w-[calc(100vw-24px)]"><MasterListPane /></div>; }\n`,
      "apps/web/src/features/inbox/ValidSplit.tsx",
    );
    expect(masterListViewportClampOk).toEqual([]);
  });

  it("enforces no-ad-hoc-pane-header on wrapping split-pane headers without false positives on ordinary cards", async () => {
    const headerViolation = await lintSnippet(
      "inkade-arch/no-ad-hoc-pane-header",
      `export function H() { return <header className="flex flex-wrap items-center border-b border-border/60 px-3 py-2.5">Queue</header>; }\n`,
      "apps/web/src/features/inbox/BadHeader.tsx",
    );
    expect(headerViolation.length).toBe(1);
    expect(headerViolation[0]).toContain("PaneHeader");

    const conditionalViolation = await lintSnippet(
      "inkade-arch/no-ad-hoc-pane-header",
      `export function H({ active }: { active: boolean }) { return <div data-slot="pane-header" className={cn("flex flex-wrap items-center border-b", active ? "py-2" : "min-h-11")} />; }\n`,
      "apps/web/src/features/tasks/BadConditionalHeader.tsx",
    );
    expect(conditionalViolation.length).toBe(1);

    const ordinaryCard = await lintSnippet(
      "inkade-arch/no-ad-hoc-pane-header",
      `export function Card() { return <div className="flex flex-wrap border-b py-2.5">content</div>; }\n`,
      "apps/web/src/features/inbox/OrdinaryCard.tsx",
    );
    expect(ordinaryCard).toEqual([]);

    const canonical = await lintSnippet(
      "inkade-arch/no-ad-hoc-pane-header",
      `export function H() { return <PaneHeader seamGroup="inbox">Queue</PaneHeader>; }\n`,
      "apps/web/src/features/inbox/GoodHeader.tsx",
    );
    expect(canonical).toEqual([]);

    const nonWrapping = await lintSnippet(
      "inkade-arch/no-ad-hoc-pane-header",
      `export function H() { return <header className="flex flex-nowrap items-center border-b py-2">Queue</header>; }\n`,
      "apps/web/src/features/inbox/NonWrappingHeader.tsx",
    );
    expect(nonWrapping).toEqual([]);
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

    const templateDep = await lintSnippet(
      "inkade-arch/no-inline-debounce-callback",
      "export function C({ id }: { id: string }) { useEffect(() => { run(id); }, [`ns:${id}`]); return null; }\n",
      "apps/web/src/features/docs/TemplateDep.tsx",
    );
    expect(templateDep).toEqual([]);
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

  it("enforces React no-render-ref-write while inline JSX helpers stay allowed", async () => {
    expect(
      (await lintSnippet("inkade-arch/no-render-ref-write", `export function C({ v }: any) { const ref = useRef(v); ref.current = v; return null; }\n`, "apps/web/src/components/BadRef.tsx")).length,
    ).toBe(1);
    expect(
      await lintSnippet("inkade-arch/no-render-ref-write", `export function C({ v }: any) { const ref = useRef(v); useLayoutEffect(() => { ref.current = v; }); return null; }\n`, "apps/web/src/components/GoodRef.tsx"),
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
    ).toBe(1);
    expect(
      (await lintSnippet("inkade-arch/no-inline-iso-slice", `export const d = new Date().toISOString().slice(0, 10);\n`, "apps/mobile/app/BadDate.tsx")).length,
    ).toBe(1);
    expect(
      await lintSnippet("inkade-arch/no-inline-iso-slice", `export const b = audit.batchId.slice(0, 10) + createdDate.slice(0, 10);\n`, "apps/web/src/features/docs/GoodSlice.tsx"),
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
      "packages/editor-host/src/useBridgeHandshake.ts",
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
        "packages/editor-host/src/useBridgeHandshake.ts",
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

  it("enforces no-raw-media-breakpoints in production source while allowing shared queries and non-width media", async () => {
    const rawUseMediaQuery = await lintSnippet(
      "inkade-arch/no-raw-media-breakpoints",
      `export function useWide() { return useMediaQuery("(min-width: 1440px)"); }\n`,
      "apps/web/src/components/shell/BadBreakpoint.tsx",
    );
    expect(rawUseMediaQuery).toHaveLength(1);
    expect(rawUseMediaQuery[0]).toContain("INKADE_MEDIA_QUERIES");

    const rawMatchMedia = await lintSnippet(
      "inkade-arch/no-raw-media-breakpoints",
      `export function q() { return window.matchMedia("(max-width: 1439px)"); }\n`,
      "packages/ui/src/composites/BadMatchMedia.tsx",
    );
    expect(rawMatchMedia).toHaveLength(1);

    const sharedQuery = await lintSnippet(
      "inkade-arch/no-raw-media-breakpoints",
      `export function useWide() { return useMediaQuery(INKADE_MEDIA_QUERIES.min1440); }\n`,
      "apps/web/src/components/shell/GoodBreakpoint.tsx",
    );
    expect(sharedQuery).toEqual([]);

    const pointerQuery = await lintSnippet(
      "inkade-arch/no-raw-media-breakpoints",
      `export function useCoarse() { return useMediaQuery("(pointer: coarse)"); }\n`,
      "apps/web/src/features/inbox/GoodPointer.tsx",
    );
    expect(pointerQuery).toEqual([]);

    const testFile = await lintSnippet(
      "inkade-arch/no-raw-media-breakpoints",
      `export function q() { return useMediaQuery("(min-width: 1440px)"); }\n`,
      "apps/web/src/components/shell/Breakpoint.test.tsx",
    );
    expect(testFile).toEqual([]);
  });

  it("enforces no-raw-toast-manager outside @inkade/ui notifier internals and tests", async () => {
    const webBypass = await lintSnippet(
      "inkade-arch/no-raw-toast-manager",
      `import { toastManager } from "@inkade/ui";
export function notify() { toastManager.add({ title: "Saved" }); }\n`,
      "apps/web/src/features/docs/BadToast.ts",
    );
    expect(webBypass).toHaveLength(2);
    expect(webBypass[0]).toContain("inkadeNotifier");

    const editorBypass = await lintSnippet(
      "inkade-arch/no-raw-toast-manager",
      `export function notify(toastManager: any) { toastManager.add({ title: "Copied" }); }\n`,
      "packages/editor/src/core/BadEditorToast.tsx",
    );
    expect(editorBypass).toHaveLength(1);

    const allowedUiNotifier = await lintSnippet(
      "inkade-arch/no-raw-toast-manager",
      `import { toastManager } from "../primitives.ts";
export function pushToast() { return toastManager.add({ title: "OK" }); }\n`,
      "packages/ui/src/composites/notifier.ts",
    );
    expect(allowedUiNotifier).toEqual([]);

    const allowedWebNotifier = await lintSnippet(
      "inkade-arch/no-raw-toast-manager",
      `import { inkadeNotifier } from "../shell/notifier.ts";
export function saveOk() { inkadeNotifier.success("Saved"); }\n`,
      "apps/web/src/features/docs/GoodToast.ts",
    );
    expect(allowedWebNotifier).toEqual([]);

    const allowedTestSpy = await lintSnippet(
      "inkade-arch/no-raw-toast-manager",
      `import { toastManager } from "@inkade/ui";
toastManager.add({ title: "Spy" });\n`,
      "apps/web/src/features/docs/GoodToast.test.tsx",
    );
    expect(allowedTestSpy).toEqual([]);

    const allowedTestHarness = await lintSnippet(
      "inkade-arch/no-raw-toast-manager",
      `import { toastManager } from "@inkade/ui";
export function resetToast() { return toastManager.add; }\n`,
      "apps/web/src/test-utils/dom-harness.ts",
    );
    expect(allowedTestHarness).toEqual([]);

    // Computed member access, namespace ui.toastManager.*, close(), and destructured methods.
    const clipperBypass = await lintSnippet(
      "inkade-arch/no-raw-toast-manager",
      `export function notify(ui: any) {
  toastManager["add"]({ title: "A" });
  ui.toastManager.add({ title: "B" });
  toastManager.close("id_1");
  const { add } = toastManager;
  return add;
}\n`,
      "apps/clipper/src/ui/popup/BadToast.ts",
    );
    expect(clipperBypass).toHaveLength(4);
    expect(clipperBypass.every((m) => m.includes("inkadeNotifier"))).toBe(true);

    const allowedClipperBridge = await lintSnippet(
      "inkade-arch/no-raw-toast-manager",
      `import { toastManager } from "@inkade/ui/primitives";
export function bridge() { return toastManager.close("id"); }\n`,
      "apps/clipper/src/ui/shared/useClipperToastBridge.ts",
    );
    expect(allowedClipperBridge).toEqual([]);
  });

  it("enforces no-raw-icon-button-or-dashed-empty while allowing UI primitives, text buttons, swatches, and explicit dropzones", async () => {
    const rawIconButtons = await lintSnippet(
      "inkade-arch/no-raw-icon-button-or-dashed-empty",
      `export function Bad({ expanded, onClose }: any) {
  return (
    <div>
      <button aria-label="Close" onClick={onClose} type="button"><CloseIcon className="size-4" /></button>
      <button onClick={onClose} type="button">{expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}</button>
    </div>
  );
}\n`,
      "apps/web/src/features/inbox/BadIconButton.tsx",
    );
    expect(rawIconButtons).toHaveLength(2);
    expect(rawIconButtons[0]).toContain("Button");

    const dashedEmpty = await lintSnippet(
      "inkade-arch/no-raw-icon-button-or-dashed-empty",
      `export function BadEmpty() {
  return <div className="rounded-lg border border-dashed border-border p-6">Nothing here</div>;
}\n`,
      "apps/web/src/features/inbox/BadEmpty.tsx",
    );
    expect(dashedEmpty).toHaveLength(1);
    expect(dashedEmpty[0]).toContain("Empty");

    const validUsages = await lintSnippet(
      "inkade-arch/no-raw-icon-button-or-dashed-empty",
      `export function Good({ selected, isDragging, isOver, onDrop, onClose }: any) {
  return (
    <section>
      <Button aria-label="Close" onClick={onClose} size="icon-xs" variant="ghost"><CloseIcon /></Button>
      <button onClick={onClose} type="button"><PlusIcon /><span>Add</span></button>
      <button aria-label="Swatch" role="radio" type="button">{selected ? <CheckIcon /> : null}</button>
      <div className="rounded-xl border-2 border-dashed p-4" data-dropzone="true" onDrop={onDrop}>Drop files</div>
      <div className="rounded-xl border-2 border-dashed p-4" data-testid="quick-capture-drop-overlay">Drop overlay</div>
      <div className={cn("rounded-lg border p-2", isDragging && "border-dashed border-primary")}>Dragging card</div>
      <div className={cn("rounded-lg border p-2", isOver && "border-dashed border-primary")}>Hovered drop card</div>
      <span className="inline-block w-4 border-t-2 border-dashed" />
    </section>
  );
}\n`,
      "apps/web/src/features/inbox/GoodPrimitives.tsx",
    );
    expect(validUsages).toEqual([]);

    const falseDragIdentDashed = await lintSnippet(
      "inkade-arch/no-raw-icon-button-or-dashed-empty",
      `export function OverviewDashed({ isOverview, isOverlap }: any) {
  return (
    <div>
      <div className={cn("rounded-lg border p-2", isOverview && "border-dashed")}>Overview card</div>
      <div className={cn("rounded-lg border p-2", isOverlap && "border-dashed")}>Overlap card</div>
    </div>
  );
}\n`,
      "apps/web/src/features/inbox/OverviewDashed.tsx",
    );
    expect(falseDragIdentDashed).toHaveLength(2);

    const uiPrimitiveSelf = await lintSnippet(
      "inkade-arch/no-raw-icon-button-or-dashed-empty",
      `export function EmptyDashed() {
  return <div className="rounded-xl border border-dashed p-6"><button type="button"><CloseIcon /></button></div>;
}\n`,
      "packages/ui/src/composites/EmptyState.tsx",
    );
    expect(uiPrimitiveSelf).toEqual([]);

    // Logical/Fragment icon children and cn({...}) object class arguments are detected too.
    const nestedIconButtons = await lintSnippet(
      "inkade-arch/no-raw-icon-button-or-dashed-empty",
      `export function Bad({ expanded, onClose }: any) {
  return (
    <div>
      <button aria-label="Close" onClick={onClose}><>{expanded && <CloseIcon />}</></button>
      <button aria-label="More" onClick={onClose}>{expanded && <ChevronDownIcon />}</button>
    </div>
  );
}\n`,
      "apps/web/src/features/inbox/BadNestedIconButtons.tsx",
    );
    expect(nestedIconButtons).toHaveLength(2);

    const objectCnDashed = await lintSnippet(
      "inkade-arch/no-raw-icon-button-or-dashed-empty",
      `export function BadCnEmpty({ active }: any) {
  return <div className={cn({ "rounded-lg border border-dashed p-4": true, "opacity-50": active })}>Empty</div>;
}\n`,
      "apps/web/src/features/inbox/BadCnEmpty.tsx",
    );
    expect(objectCnDashed).toHaveLength(1);

    // Bare single-edge dashed dividers are not empty-state containers.
    const dividerLines = await lintSnippet(
      "inkade-arch/no-raw-icon-button-or-dashed-empty",
      `export function Dividers() {
  return (
    <div>
      <div className="border-t border-dashed border-border" />
      <div className={cn("border-b border-dashed", "w-full")} />
    </div>
  );
}\n`,
      "apps/web/src/features/inbox/Dividers.tsx",
    );
    expect(dividerLines).toEqual([]);
  });

  it("enforces no-adhoc-keydown-overlay-guard outside shortcuts.ts and allows unified guards", async () => {
    const violations = await lintSnippet(
      "inkade-arch/no-adhoc-keydown-overlay-guard",
      `export function isEditableEventTarget(t: any) { return Boolean(t); }
export function hasActiveOverlayInDom() { return Boolean(document.querySelector('[role="dialog"]')); }
export function Demo() {
  window.addEventListener("keydown", (e) => {
    if ((e.target as HTMLElement)?.closest('[role="dialog"]')) return;
  });
  return null;
}\n`,
      "apps/web/src/features/tasks/BadKeyguard.ts",
    );
    expect(violations).toHaveLength(4);

    const shortcutsCore = await lintSnippet(
      "inkade-arch/no-adhoc-keydown-overlay-guard",
      `export function isEditableEventTarget() { return false; }
export function hasActiveOverlayInDom() { return Boolean(document.querySelector('[role="dialog"]')); }\n`,
      "apps/web/src/lib/shortcuts.ts",
    );
    expect(shortcutsCore).toEqual([]);

    const jsxAndHookViolations = await lintSnippet(
      "inkade-arch/no-adhoc-keydown-overlay-guard",
      `export function KeyHandlers() {
  useEventListener("keydown", (e: any) => {
    if ((e.target as HTMLElement)?.closest('[role="dialog"]')) return;
  });
  return (
    <div onKeyDown={(e: any) => {
      if ((e.target as HTMLElement)?.matches('[role="menu"]')) return;
    }} />
  );
}\n`,
      "apps/web/src/features/tasks/BadJsxKeyguard.tsx",
    );
    expect(jsxAndHookViolations).toHaveLength(2);

    const validBusinessConsumer = await lintSnippet(
      "inkade-arch/no-adhoc-keydown-overlay-guard",
      `import { hasActiveOverlayInDom, isEditableEventTarget } from "../../lib/shortcuts.ts";
export function resolveDrag(target: Element) { return target.closest('[role="dialog"]'); }
export function setup() {
  window.addEventListener("keydown", (e) => {
    if (hasActiveOverlayInDom() || isEditableEventTarget(e.target)) return;
  });
}\n`,
      "apps/web/src/features/tasks/GoodKeyguard.ts",
    );
    expect(validBusinessConsumer).toEqual([]);

    const captureAndObjectMethodViolations = await lintSnippet(
      "inkade-arch/no-adhoc-keydown-overlay-guard",
      `export function KeyHandlers() {
  const handler = {
    onKeyDown(e: any) {
      if ((e.target as HTMLElement)?.closest('[role="dialog"]')) return;
    },
  };
  return (
    <div onKeyDownCapture={(e: any) => {
      if ((e.target as HTMLElement)?.matches('[role="menu"]')) return;
    }} onClick={() => handler} />
  );
}\n`,
      "apps/web/src/features/tasks/BadCaptureKeyguard.tsx",
    );
    expect(captureAndObjectMethodViolations).toHaveLength(2);

    // A guard call elsewhere in the function no longer exempts handwritten closest checks.
    const guardAfterCheckViolation = await lintSnippet(
      "inkade-arch/no-adhoc-keydown-overlay-guard",
      `import { hasActiveOverlayInDom } from "../../lib/shortcuts.ts";
export function onKeyDown(e: any) {
  if ((e.target as HTMLElement)?.closest('[role="dialog"]')) return;
  if (e.key === "Escape") hasActiveOverlayInDom();
}\n`,
      "apps/web/src/features/tasks/BadGuardAfterCheck.ts",
    );
    expect(guardAfterCheckViolation).toHaveLength(1);

    const guardInUnrelatedBranchViolation = await lintSnippet(
      "inkade-arch/no-adhoc-keydown-overlay-guard",
      `import { hasActiveOverlayInDom } from "../../lib/shortcuts.ts";
export function onKeyDown(e: any) {
  if (e.key === "x") {
    if (hasActiveOverlayInDom()) return;
  }
  if ((e.target as HTMLElement)?.closest('[role="dialog"]')) return;
}\n`,
      "apps/web/src/features/tasks/BadGuardBranch.ts",
    );
    expect(guardInUnrelatedBranchViolation).toHaveLength(1);
  });

  it("enforces no-raw-mobile-palette-tokens across Mobile UI/app dirs including computed/destructured forms", async () => {
    const violations = await lintSnippet(
      "inkade-arch/no-raw-mobile-palette-tokens",
      `export function BadCard({ theme }: any) {
  return { bg: theme.colors.card, bd: theme.colors.border, p: theme.colors.primary, onP: theme.colors.onPrimary, bg2: theme.colors.background, inp: theme.colors.input, gr: theme.colors.ground };
}\n`,
      "apps/mobile/src/features/shell-modal/BadCard.tsx",
    );
    expect(violations).toHaveLength(7);

    const expandedAndBypassViolations = await lintSnippet(
      "inkade-arch/no-raw-mobile-palette-tokens",
      `export function BadComponent({ theme }: any) {
  const { colors } = theme;
  const palette = theme.colors;
  const { primary, ["ground"]: g } = theme.colors;
  const { colors: { border } } = theme;
  return {
    a: colors.background,
    b: palette["primary"],
    c: theme.colors["input"],
    d: primary,
    e: g,
    f: border,
  };
}
export function BadParam({ colors }: any) {
  return colors["card"];
}\n`,
      "apps/mobile/src/components/native/BadPrimitive.tsx",
    );
    expect(expandedAndBypassViolations).toHaveLength(7);

    const appViolations = await lintSnippet(
      "inkade-arch/no-raw-mobile-palette-tokens",
      `export function BadRoute({ theme }: any) {
  return theme.colors["ground"];
}\n`,
      "apps/mobile/app/BadScreen.tsx",
    );
    expect(appViolations).toHaveLength(1);

    const editorViolations = await lintSnippet(
      "inkade-arch/no-raw-mobile-palette-tokens",
      `export function BadEditor({ theme }: any) {
  const { colors } = theme;
  return colors.primary;
}\n`,
      "apps/mobile/src/editor/BadChrome.tsx",
    );
    expect(editorViolations).toHaveLength(1);

    const libAndShellViolations = await lintSnippet(
      "inkade-arch/no-raw-mobile-palette-tokens",
      `export function BadHelper(theme: any) {
  return { bg: theme.colors.card, fg: theme.colors.onPrimary };
}\n`,
      "apps/mobile/src/lib/BadThemeHelper.ts",
    );
    expect(libAndShellViolations).toHaveLength(2);

    const semanticValid = await lintSnippet(
      "inkade-arch/no-raw-mobile-palette-tokens",
      `export function GoodCard({ theme, accentMap, resolveChipColors }: any) {
  const { colors } = theme;
  const paperBorder = theme.colors.paper.border;
  const paperBg = theme.colors.paper.background;
  return { bg: colors.subtleSurface, bd: colors.surfaceRim, p: theme.colors.actionTint, onP: theme.colors.actionTintOnSolid, hl: theme.colors.hairline, c: theme.colors.canvas, sw: accentMap.indigo.primary, paperBorder, paperBg };
}
export function GoodBadge({ theme, resolveBadgeColors }: any) {
  const colors = resolveBadgeColors(theme, "accent");
  return { a: colors.backgroundColor, b: theme.colors["actionTint"] };
}\n`,
      "apps/mobile/src/components/native/GoodPrimitive.tsx",
    );
    expect(semanticValid).toEqual([]);

    const allowlistedHelper = await lintSnippet(
      "inkade-arch/no-raw-mobile-palette-tokens",
      `export function resolveRowSurfaceColor(theme: any, surface: string) {
  return surface === "ground" ? theme.colors.ground : theme.colors.card;
}\n`,
      "apps/mobile/src/components/native/native-row-chip-helpers.ts",
    );
    expect(allowlistedHelper).toEqual([]);

    // Business objects named *.colors.* are not Mobile theme palettes.
    const businessColorsValid = await lintSnippet(
      "inkade-arch/no-raw-mobile-palette-tokens",
      `export function Badge({ badge, tag }: any) {
  const { colors } = badge;
  return { a: badge.colors.primary, b: tag.colors.border, c: colors.background };
}\n`,
      "apps/mobile/src/features/shell-modal/BusinessColors.tsx",
    );
    expect(businessColorsValid).toEqual([]);

    // Real palette sources stay covered: useMobileTheme destructuring/aliases and param escape.
    const realPaletteViolations = await lintSnippet(
      "inkade-arch/no-raw-mobile-palette-tokens",
      `import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
export function HookAlias() {
  const { theme: uiTheme } = useMobileTheme();
  return { a: uiTheme.colors.card, b: uiTheme.colors.background };
}
export function DirectColors() {
  const { colors } = useMobileTheme();
  return colors.border;
}
export function ParamEscape(colors: any) {
  return colors.primary;
}
`,
      "apps/mobile/src/features/shell-modal/RealPalette.tsx",
    );
    expect(realPaletteViolations).toHaveLength(4);
  });

  it("enforces no-raw-mobile-primitives across UI/lib/app dirs including raw Modal while exempting canonical wrappers, type imports, and tests", async () => {
    const featureViolations = await lintSnippet(
      "inkade-arch/no-raw-mobile-primitives",
      `import { TextInput, Switch, Alert, Modal, View } from "react-native";
export function Bad() { return <View />; }\n`,
      "apps/mobile/src/features/daily/BadForm.tsx",
    );
    expect(featureViolations).toHaveLength(4);
    expect(featureViolations[0]).toContain("MobileInput");
    expect(featureViolations[1]).toContain("MobileSwitch");
    expect(featureViolations[2]).toContain("ConfirmActionSheet");
    expect(featureViolations[3]).toContain("MobileBottomSheet");

    const componentAndLibViolations = await lintSnippet(
      "inkade-arch/no-raw-mobile-primitives",
      `import { Modal, TextInput } from "react-native";
export function CustomSheet() { return <Modal visible><TextInput /></Modal>; }\n`,
      "apps/mobile/src/components/CustomSheet.tsx",
    );
    expect(componentAndLibViolations).toHaveLength(2);

    const libModalViolation = await lintSnippet(
      "inkade-arch/no-raw-mobile-primitives",
      `import { Modal, Alert } from "react-native";
export function LibHelper() { Alert.alert("no"); return <Modal visible={false} />; }\n`,
      "apps/mobile/src/lib/modal-helper.tsx",
    );
    expect(libModalViolation).toHaveLength(2);

    const appAndNamespaceViolations = await lintSnippet(
      "inkade-arch/no-raw-mobile-primitives",
      `import * as RN from "react-native";
const { Switch, Modal } = require("react-native");
export function BadRoute() {
  RN.Alert.alert("warn");
  return (
    <>
      <RN.Modal visible />
      <RN.TextInput />
    </>
  );
}\n`,
      "apps/mobile/app/BadRoute.tsx",
    );
    expect(appAndNamespaceViolations).toHaveLength(5);

    const allowedTypeAndNative = await lintSnippet(
      "inkade-arch/no-raw-mobile-primitives",
      `import type { TextInput } from "react-native";
import { View } from "react-native";
import { MobileInput, MobileSwitch } from "../../components/native/index.ts";
export function Good({ inputRef }: { inputRef: React.RefObject<TextInput | null> }) {
  return <View><MobileInput ref={inputRef} value="" onChangeText={() => undefined} /><MobileSwitch value onValueChange={() => undefined} /></View>;
}\n`,
      "apps/mobile/src/features/daily/GoodForm.tsx",
    );
    expect(allowedTypeAndNative).toEqual([]);

    const allowedInSwitchWrapper = await lintSnippet(
      "inkade-arch/no-raw-mobile-primitives",
      `import { Switch } from "react-native";
export function MobileSwitch(props: any) { return <Switch {...props} />; }\n`,
      "apps/mobile/src/components/native/MobileSwitch.tsx",
    );
    expect(allowedInSwitchWrapper).toEqual([]);

    const allowedInModalWrapper = await lintSnippet(
      "inkade-arch/no-raw-mobile-primitives",
      `import { Modal } from "react-native";
export function MobileBottomSheet(props: any) { return <Modal {...props} />; }\n`,
      "apps/mobile/src/components/native/MobileBottomSheet.tsx",
    );
    expect(allowedInModalWrapper).toEqual([]);

    const allowedInSearchWrapper = await lintSnippet(
      "inkade-arch/no-raw-mobile-primitives",
      `import { TextInput } from "react-native";
export function MobileSearchInput(props: any) { return <TextInput {...props} />; }\n`,
      "apps/mobile/src/components/native/MobileSearchInput.tsx",
    );
    expect(allowedInSearchWrapper).toEqual([]);

    const exemptTest = await lintSnippet(
      "inkade-arch/no-raw-mobile-primitives",
      `import { TextInput, Switch, Alert, Modal } from "react-native";
export const refs = [TextInput, Switch, Alert, Modal];\n`,
      "apps/mobile/src/features/daily/Form.test.tsx",
    );
    expect(exemptTest).toEqual([]);
  });

  it("enforces no-mobile-negative-row-margin on and around MobileRow while allowing positive/zero margins and non-row containers", async () => {
    const violations = await lintSnippet(
      "inkade-arch/no-mobile-negative-row-margin",
      `import { StyleSheet, View } from "react-native";
const styles = StyleSheet.create({
  negWrap: { marginHorizontal: -18 },
  negRow: { marginHorizontal: -16 },
});
export function Bad({ theme }: any) {
  return (
    <>
      <MobileRow style={{ marginHorizontal: -16 }} title="Direct" />
      <View style={[{ marginHorizontal: -theme.spacing.screenX }]}><MobileRow title="Anc" /></View>
      <View style={styles.negWrap}><MobileRow style={styles.negRow} title="Sheet" /></View>
    </>
  );
}\n`,
      "apps/mobile/src/features/tasks/BadRowMargins.tsx",
    );
    expect(violations).toHaveLength(4);
    expect(violations.every((v) => v.includes("inset="))).toBe(true);

    const validUsages = await lintSnippet(
      "inkade-arch/no-mobile-negative-row-margin",
      `import { StyleSheet, Text, View } from "react-native";
const styles = StyleSheet.create({
  posWrap: { marginHorizontal: 18 },
  unrelatedNeg: { marginHorizontal: -8 },
});
export function Good({ theme }: any) {
  return (
    <>
      <View style={styles.posWrap}><MobileRow inset="none" style={{ marginHorizontal: 0 }} title="Safe" /></View>
      <View style={{ marginHorizontal: theme.spacing.screenX }}><MobileRow inset="screen" title="Inset" /></View>
      <View style={styles.unrelatedNeg}><Text>Chart bleed</Text></View>
    </>
  );
}\n`,
      "apps/mobile/src/features/tasks/GoodRowMargins.tsx",
    );
    expect(validUsages).toEqual([]);

    const exemptTest = await lintSnippet(
      "inkade-arch/no-mobile-negative-row-margin",
      `export function RowTest() { return <MobileRow style={{ marginHorizontal: -16 }} title="Test" />; }\n`,
      "apps/mobile/src/features/tasks/RowMargins.test.tsx",
    );
    expect(exemptTest).toEqual([]);
  });

  it("enforces no-mobile-hardcoded-hex across components/features/lib/app while exempting src/theme, tests, and non-color tags", async () => {
    const featureViolations = await lintSnippet(
      "inkade-arch/no-mobile-hardcoded-hex",
      `const PILL_BG = "#181A20";
export function BadPill() {
  return <View style={{ backgroundColor: PILL_BG, borderColor: "#fff", color: "#abc" }} />;
}\n`,
      "apps/mobile/src/features/daily/BadPill.tsx",
    );
    expect(featureViolations).toHaveLength(3);
    expect(featureViolations[0]).toContain("useMobileTheme");

    const componentViolations = await lintSnippet(
      "inkade-arch/no-mobile-hardcoded-hex",
      `export function BadBadge() {
  return <View style={{ backgroundColor: "#141518", shadowColor: "#000000" }} />;
}\n`,
      "apps/mobile/src/components/native/BadBadge.tsx",
    );
    expect(componentViolations).toHaveLength(2);

    const libViolation = await lintSnippet(
      "inkade-arch/no-mobile-hardcoded-hex",
      `export const DEFAULT_TINT = "#2563EB";\n`,
      "apps/mobile/src/lib/colors.ts",
    );
    expect(libViolation).toHaveLength(1);

    const appTemplateViolation = await lintSnippet(
      "inkade-arch/no-mobile-hardcoded-hex",
      `export function BadRoute() { return <View style={{ backgroundColor: \`#0F172A\` }} />; }\n`,
      "apps/mobile/app/BadScreen.tsx",
    );
    expect(appTemplateViolation).toHaveLength(1);

    const allowedThemeTokensAndTags = await lintSnippet(
      "inkade-arch/no-mobile-hardcoded-hex",
      `export function Good({ theme }: any) {
  const tag = "#cafe";
  return <View data-tag={tag} style={{ backgroundColor: theme.colors.trough, borderColor: theme.colors.surfaceRim }} />;
}\n`,
      "apps/mobile/src/features/daily/GoodPill.tsx",
    );
    expect(allowedThemeTokensAndTags).toEqual([]);

    const exemptThemeDir = await lintSnippet(
      "inkade-arch/no-mobile-hardcoded-hex",
      `export const PALETTE = { canvas: "#FFFFFF", dark: "#141518" };\n`,
      "apps/mobile/src/theme/token-palettes.ts",
    );
    expect(exemptThemeDir).toEqual([]);

    const exemptTest = await lintSnippet(
      "inkade-arch/no-mobile-hardcoded-hex",
      `export const expected = "#181A20";\n`,
      "apps/mobile/app/__tests__/ThemeCheck.test.tsx",
    );
    expect(exemptTest).toEqual([]);
  });

  it("enforces no-mobile-hardcoded-rgba across components/features/shell/lib/app while exempting src/theme, tests, and dynamic template interpolation", async () => {
    const componentViolations = await lintSnippet(
      "inkade-arch/no-mobile-hardcoded-rgba",
      `export function BadToast() {
  return <View style={{ backgroundColor: "rgba(24, 24, 27, 0.96)", borderColor: \`rgb(0, 0, 0)\` }} />;
}\n`,
      "apps/mobile/src/components/BadToast.tsx",
    );
    expect(componentViolations).toHaveLength(2);
    expect(componentViolations[0]).toContain("useMobileTheme");

    const featureAndLibViolations = await lintSnippet(
      "inkade-arch/no-mobile-hardcoded-rgba",
      `export const WASH = "rgba(255, 255, 255, 0.08)";\n`,
      "apps/mobile/src/features/tasks/Wash.ts",
    );
    expect(featureAndLibViolations).toHaveLength(1);

    const dynamicInterpolationAllowed = await lintSnippet(
      "inkade-arch/no-mobile-hardcoded-rgba",
      `export function withAlpha(r: number, g: number, b: number, a: number) {
  return \`rgba(\${r}, \${g}, \${b}, \${a})\`;
}\n`,
      "apps/mobile/src/features/tasks/agenda/agenda-palette.ts",
    );
    expect(dynamicInterpolationAllowed).toEqual([]);

    const exemptThemeDir = await lintSnippet(
      "inkade-arch/no-mobile-hardcoded-rgba",
      `export const SCRIM = "rgba(15, 23, 42, 0.45)";\n`,
      "apps/mobile/src/theme/token-palettes.ts",
    );
    expect(exemptThemeDir).toEqual([]);

    const exemptTest = await lintSnippet(
      "inkade-arch/no-mobile-hardcoded-rgba",
      `export const expected = "rgba(244, 246, 250, 0.22)";\n`,
      "apps/mobile/src/components/native/native-primitives-polish.test.ts",
    );
    expect(exemptTest).toEqual([]);
  });

  it("enforces no-app-n-plus-one-search in web/mobile app code while allowing searchEnriched, outlineNodes.search, and tests", async () => {
    const webSearchViolation = await lintSnippet(
      "inkade-arch/no-app-n-plus-one-search",
      `export async function badSearch(searchIndex: { search: (q: string) => Promise<unknown[]> }) {
  return searchIndex.search("hello");
}\n`,
      "apps/web/src/components/command-palette/BadSearch.ts",
    );
    expect(webSearchViolation).toHaveLength(1);
    expect(webSearchViolation[0]).toContain("searchEnriched");

    const mobileDestructuredViolation = await lintSnippet(
      "inkade-arch/no-app-n-plus-one-search",
      `export async function badMobileSearch(stores: { searchIndex: { search: (q: string) => Promise<unknown[]> } }) {
  const { searchIndex: idx } = stores;
  const { search } = stores.searchIndex;
  return [await idx?.["search"]("q1"), await search("q2")];
}\n`,
      "apps/mobile/src/features/search/BadMobileSearch.ts",
    );
    expect(mobileDestructuredViolation).toHaveLength(2);

    const allowedEnrichedAndClientOutlineSearch = await lintSnippet(
      "inkade-arch/no-app-n-plus-one-search",
      `export async function goodSearch(
  stores: { searchIndex: { searchEnriched: (q: string) => Promise<unknown[]> } },
  client: { outlineNodes: { search: (params: { q: string }) => Promise<unknown[]> } },
) {
  const hits = await stores.searchIndex.searchEnriched("hello");
  const nodes = await client.outlineNodes.search({ q: "hello" });
  return { hits, nodes };
}\n`,
      "apps/web/src/features/shell/GoodSearch.ts",
    );
    expect(allowedEnrichedAndClientOutlineSearch).toEqual([]);

    const exemptTestFile = await lintSnippet(
      "inkade-arch/no-app-n-plus-one-search",
      `export async function testSearch(searchIndex: { search: (q: string) => Promise<unknown[]> }) {
  return searchIndex.search("fixture");
}\n`,
      "apps/mobile/src/storage/sync-sqlite-helpers.test.ts",
    );
    expect(exemptTestFile).toEqual([]);
  });

  it("enforces no-mobile-hot-path-secure-token outside credential/factory allowlist while permitting injected options.getSecureToken in transport", async () => {
    const directHotPathViolation = await lintSnippet(
      "inkade-arch/no-mobile-hot-path-secure-token",
      `import { getSecureToken, loadCredentials } from "../../storage/credentials.ts";
export async function badFetch() {
  const tok = await getSecureToken();
  const creds = await loadCredentials();
  return [tok, creds];
}\n`,
      "apps/mobile/src/features/search/BadHotPath.ts",
    );
    expect(directHotPathViolation).toHaveLength(2);

    const transportDirectCallViolation = await lintSnippet(
      "inkade-arch/no-mobile-hot-path-secure-token",
      `export async function badTransport(options: { getSecureToken: () => Promise<string | null> }) {
  const cached = await options.getSecureToken();
  const leaked = await getSecureToken();
  return [cached, leaked];
}\n`,
      "apps/mobile/src/api/mobile-http-transport.ts",
    );
    expect(transportDirectCallViolation).toHaveLength(1);

    const transportInjectedOptionAllowed = await lintSnippet(
      "inkade-arch/no-mobile-hot-path-secure-token",
      `export async function goodTransport(options: { getSecureToken: () => Promise<string | null> }) {
  return options.getSecureToken();
}\n`,
      "apps/mobile/src/api/mobile-http-transport.ts",
    );
    expect(transportInjectedOptionAllowed).toEqual([]);

    const allowlistedFactory = await lintSnippet(
      "inkade-arch/no-mobile-hot-path-secure-token",
      `export async function createClient(getSecureToken: () => Promise<string | null>, loadCredentials: () => Promise<unknown>) {
  return [await getSecureToken(), await loadCredentials()];
}\n`,
      "apps/mobile/src/api/mobile-client-factory.ts",
    );
    expect(allowlistedFactory).toEqual([]);

    const exemptTestFile = await lintSnippet(
      "inkade-arch/no-mobile-hot-path-secure-token",
      `export async function testToken(getSecureToken: () => Promise<string | null>) {
  return getSecureToken();
}\n`,
      "apps/mobile/src/features/search/useMobileUnifiedSearch.test.ts",
    );
    expect(exemptTestFile).toEqual([]);
  });

  it("enforces no-router-react-lazy in apps/web/src/router* while allowing lazyRouteComponent, route.lazy(), lazy-named.ts, and router tests", async () => {
    const reactLazyViolation = await lintSnippet(
      "inkade-arch/no-router-react-lazy",
      `import React, { lazy } from "react";
import { lazyNamed } from "./lazy-named.ts";
export const A = React.lazy(() => import("./A.tsx"));
export const B = lazy(() => import("./B.tsx"));
export const C = lazyNamed(() => import("./C.tsx"), "C");
`,
      "apps/web/src/router/route-views.tsx",
    );
    expect(reactLazyViolation).toHaveLength(5);
    expect(reactLazyViolation[0]).toContain("lazyRouteComponent");

    const routerRootViolation = await lintSnippet(
      "inkade-arch/no-router-react-lazy",
      `import { lazyNamed } from "./router/lazy-named.ts";
export const Bad = lazyNamed(() => import("./Bad.tsx"), "Bad");
`,
      "apps/web/src/router.tsx",
    );
    expect(routerRootViolation).toHaveLength(2);

    const nativeTanstackRouterAllowed = await lintSnippet(
      "inkade-arch/no-router-react-lazy",
      `import { createRoute, lazyRouteComponent } from "@tanstack/react-router";
export const LazyComp = lazyRouteComponent(() => import("./Good.tsx"), "Good");
export function wireLazy(route: { lazy: (fn: () => Promise<unknown>) => unknown }) {
  return route.lazy(() => import("./Good.lazy.tsx"));
}
`,
      "apps/web/src/router/route-views.tsx",
    );
    expect(nativeTanstackRouterAllowed).toEqual([]);

    const lazyNamedHelperFileAllowed = await lintSnippet(
      "inkade-arch/no-router-react-lazy",
      `import { lazy } from "react";
export function lazyNamed(loader: () => Promise<Record<string, unknown>>, name: string) {
  return lazy(async () => ({ default: (await loader())[name] as never }));
}
`,
      "apps/web/src/router/lazy-named.ts",
    );
    expect(lazyNamedHelperFileAllowed).toEqual([]);

    const exemptRouterTest = await lintSnippet(
      "inkade-arch/no-router-react-lazy",
      `import { lazy } from "react";
export const MockLazy = lazy(() => Promise.resolve({ default: () => null }));
`,
      "apps/web/src/router/route-views.test.tsx",
    );
    expect(exemptRouterTest).toEqual([]);
  });
  it("enforces no-inline-route-zod-schema in v1 routes while allowing built-in parsers, contract validators, tests, and core validators", async () => {
    const zodImport = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `import { z } from "zod";\n`,
      "apps/server/src/routes/v1/foo.ts",
    );
    expect(zodImport).toHaveLength(1);
    expect(zodImport[0]).toContain("@inkade/core/validators");

    const zodObject = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `export const bodySchema = z.object({ id: z.string() });\n`,
      "apps/server/src/routes/v1/foo.ts",
    );
    // Both the `z.object` container and the nested `z.string()` leaf are reported.
    expect(zodObject).toHaveLength(2);
    expect(zodObject[0]).toContain("validateContractJson");

    const zodCoerce = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `export const page = z.coerce.number();\n`,
      "apps/server/src/routes/v1/foo.ts",
    );
    expect(zodCoerce).toHaveLength(1);

    const zodPrimitiveFactories = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `export const id = z.string();\nexport const ids = z.array(z.string());\n`,
      "apps/server/src/routes/v1/foo.ts",
    );
    expect(zodPrimitiveFactories.length).toBeGreaterThan(0);

    const dynamicZodImport = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `export const load = () => import("zod");\n`,
      "apps/server/src/routes/v1/foo.ts",
    );
    expect(dynamicZodImport).toHaveLength(1);
    expect(dynamicZodImport[0]).toContain("@inkade/core/validators");

    const requireZodImport = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `const zod = require("zod");\n`,
      "apps/server/src/routes/v1/foo.ts",
    );
    expect(requireZodImport).toHaveLength(1);
    expect(requireZodImport[0]).toContain("@inkade/core/validators");

    const inlineSafeParse = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `schema.safeParse(payload);\n`,
      "apps/server/src/routes/v1/foo.ts",
    );
    expect(inlineSafeParse).toHaveLength(1);

    const builtinParsersAllowed = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `export const a = JSON.parse(raw);
export const b = Date.parse(iso);
export const n = Number.parseInt("42", 10);
export const u = URL.parse("https://example.com");\n`,
      "apps/server/src/routes/v1/good-builtin.ts",
    );
    expect(builtinParsersAllowed).toEqual([]);

    const contractValidationAllowed = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `import { fooSchema } from "@inkade/core/validators";
import { validateContractJson } from "../contract-route.ts";
export const handler = () => validateContractJson(fooSchema);\n`,
      "apps/server/src/routes/v1/good-contract.ts",
    );
    expect(contractValidationAllowed).toEqual([]);

    const importedCoreSchemaAllowed = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `import { runBriefingJobInputSchema } from "@inkade/core";
export const parsed = runBriefingJobInputSchema.safeParse(rawBody);\n`,
      "apps/server/src/routes/v1/good-core-schema.ts",
    );
    expect(importedCoreSchemaAllowed).toEqual([]);

    const testFileIgnored = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `import { z } from "zod";
export const s = z.object({});\n`,
      "apps/server/src/routes/v1/foo.test.ts",
    );
    expect(testFileIgnored).toEqual([]);

    const apiV1MountFileZod = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `export const bodySchema = z.object({ id: z.string() });\n`,
      "apps/server/src/routes/api-v1.ts",
    );
    expect(apiV1MountFileZod.length).toBeGreaterThan(0);

    const validatorsPackageIgnored = await lintSnippet(
      "inkade-arch/no-inline-route-zod-schema",
      `import { z } from "zod";
export const s = z.object({});\n`,
      "packages/core/src/validators/foo.ts",
    );
    expect(validatorsPackageIgnored).toEqual([]);
  });

  it("enforces no-sdk-handwritten-request-dto while allowing core aliases, multipart wrappers, Better Auth inputs, transport options, and tests", async () => {
    const exportedInterface = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface UpdateFooInput { readonly title: string; }\n`,
      "packages/sdk/src/resources/foo.ts",
    );
    expect(exportedInterface).toHaveLength(1);
    expect(exportedInterface[0]).toContain("@inkade/core/contracts");

    const exportedObjectAlias = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export type ListFooQuery = { readonly q?: string };\n`,
      "packages/sdk/src/resources/foo.ts",
    );
    expect(exportedObjectAlias).toHaveLength(1);

    const inlineMethodParam = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface FooResource { update(id: string, input: { title: string }): Promise<void>; }\n`,
      "packages/sdk/src/resources/foo.ts",
    );
    expect(inlineMethodParam).toHaveLength(1);
    expect(inlineMethodParam[0]).toContain('Inline request object parameter "input"');

    const exportedFunctionParam = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export function updateFoo(input: { title: string }) { return input; }\n`,
      "packages/sdk/src/resources/foo.ts",
    );
    expect(exportedFunctionParam).toHaveLength(1);

    const queryKeysInterface = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface FooListFilter { readonly q?: string; }\n`,
      "packages/sdk/src/query-keys.ts",
    );
    expect(queryKeysInterface).toHaveLength(1);

    const queryKeysInlineObjectParam = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export const keys = { attachments: (filter: { entityId?: string } = {}) => filter };\n`,
      "packages/sdk/src/query-keys.ts",
    );
    expect(queryKeysInlineObjectParam).toHaveLength(1);

    const indexSignatureIntersection = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `import type { Base } from "@inkade/core/contracts";\nexport type BadFilter = Base & { readonly [key: string]: unknown };\n`,
      "packages/sdk/src/query-keys.ts",
    );
    expect(indexSignatureIntersection).toHaveLength(1);

    const oversizedIntersection = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `import type { Base } from "@inkade/core/contracts";\nexport type WideFilter = Base & {
  readonly a?: string;
  readonly b?: string;
  readonly c?: string;
  readonly d?: string;
  readonly e?: string;
};\n`,
      "packages/sdk/src/query-keys.ts",
    );
    expect(oversizedIntersection).toHaveLength(1);

    const requestSuffixInterface = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface RenameFooRequest { readonly title: string; }\n`,
      "packages/sdk/src/resources/foo.ts",
    );
    expect(requestSuffixInterface).toHaveLength(1);

    const betterAuthCommentCannotExempt = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `// Better Auth /api/auth/* protocol type
export interface CustomAuthInput { readonly email: string; readonly password: string; }\n`,
      "packages/sdk/src/resources/bootstrap.ts",
    );
    expect(betterAuthCommentCannotExempt).toHaveLength(1);

    const renamedInlineRequestParam = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface FooResource { update(id: string, req: { title: string }): Promise<void>; }\n`,
      "packages/sdk/src/resources/foo.ts",
    );
    expect(renamedInlineRequestParam).toHaveLength(1);
    expect(renamedInlineRequestParam[0]).toContain('Inline request object parameter "req"');

    const binaryDtoOutsideMultipartFile = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface UploadBytesInput { readonly bytes: Uint8Array; }\n`,
      "packages/sdk/src/resources/sync.ts",
    );
    expect(binaryDtoOutsideMultipartFile).toHaveLength(1);

    const scalarOverridesAllowed = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `import type { ClientQueryInput } from "@inkade/core/contracts";
import type { ListTasksQuery } from "@inkade/core";
export type TaskListFilter = ClientQueryInput<
  Omit<ListTasksQuery, "includeCompleted" | "includeTrashed" | "limit" | "offset">
> & {
  readonly includeCompleted?: boolean | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
};\n`,
      "packages/sdk/src/query-keys.ts",
    );
    expect(scalarOverridesAllowed).toEqual([]);

    const minimalTransportOptionsAllowed = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface FooResource {
  watch(id: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<void>;
}\n`,
      "packages/sdk/src/resources/foo.ts",
    );
    expect(minimalTransportOptionsAllowed).toEqual([]);

    const nonTransportOptionsFlagged = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface FooResource {
  update(id: string, options?: { readonly title?: string }): Promise<void>;
}\n`,
      "packages/sdk/src/resources/foo.ts",
    );
    expect(nonTransportOptionsFlagged).toHaveLength(1);

    const multipartBytesAllowed = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface UploadBytesInput { readonly bytes: Uint8Array; }\n`,
      "packages/sdk/src/resources/ingest-pdf.ts",
    );
    expect(multipartBytesAllowed).toEqual([]);

    const pureCoreAlias = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `import type { UpdateFooInput as CoreUpdateFooInput } from "@inkade/core/contracts";
export type UpdateFooInput = CoreUpdateFooInput;\n`,
      "packages/sdk/src/resources/foo.ts",
    );
    expect(pureCoreAlias).toEqual([]);

    const utilityMappedCoreAlias = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `import type { ClientQueryInput } from "@inkade/core/contracts";
import type { ListFooQuery } from "@inkade/core";
export type ListFooFilter = ClientQueryInput<ListFooQuery> & { readonly limit?: number };\n`,
      "packages/sdk/src/query-keys.ts",
    );
    expect(utilityMappedCoreAlias).toEqual([]);

    const multipartWrapperAllowed = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface UploadFooInput { readonly file: Blob; readonly bytes: Uint8Array; }\n`,
      "packages/sdk/src/resources/ingest-pdf.ts",
    );
    expect(multipartWrapperAllowed).toEqual([]);

    const betterAuthAllowed = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface AuthEmailSignInInput { readonly email: string; readonly password: string; }\n`,
      "packages/sdk/src/resources/bootstrap.ts",
    );
    expect(betterAuthAllowed).toEqual([]);

    const transportOptionsAllowed = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface FooResource {
  update(id: string, options?: { readonly signal?: AbortSignal; readonly idempotencyKey?: string }): Promise<void>;
}\n`,
      "packages/sdk/src/resources/foo.ts",
    );
    expect(transportOptionsAllowed).toEqual([]);

    const contractTypeReferenceAllowed = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `import type { UpdateFooInput as CoreUpdateFooInput } from "@inkade/core/contracts";
export interface FooResource { update(id: string, input: CoreUpdateFooInput): Promise<void>; }\n`,
      "packages/sdk/src/resources/foo.ts",
    );
    expect(contractTypeReferenceAllowed).toEqual([]);

    const testFileIgnored = await lintSnippet(
      "inkade-arch/no-sdk-handwritten-request-dto",
      `export interface UpdateFooInput { readonly title: string; }\n`,
      "packages/sdk/src/resources/foo.test.ts",
    );
    expect(testFileIgnored).toEqual([]);
  });

  it("upgrades require-zod-route-params to accept validateContractParam and catch unvalidated v1Subpath params", async () => {
    expect(
      await lintSnippet(
        "inkade-arch/require-zod-route-params",
        `app.get("/docs/:id", validateContractParam(schema), (c: any) => c.text("ok"));\n`,
        "apps/server/src/routes/v1/good-contract.ts",
      ),
    ).toEqual([]);

    expect(
      (
        await lintSnippet(
          "inkade-arch/require-zod-route-params",
          `app.get(v1Subpath(GET_FOO_ENDPOINT), (c: any) => c.req.param("id"));\n`,
          "apps/server/src/routes/v1/bad-subpath.ts",
        )
      ).length,
    ).toBe(1);

    expect(
      await lintSnippet(
        "inkade-arch/require-zod-route-params",
        `app.get(v1Subpath(GET_FOO_ENDPOINT), validateContractParam(schema), (c: any) => c.req.valid("param").id);\n`,
        "apps/server/src/routes/v1/good-subpath.ts",
      ),
    ).toEqual([]);

    expect(
      (
        await lintSnippet(
          "inkade-arch/require-zod-route-params",
          `app.get(v1Subpath(GET_FOO_ENDPOINT), (c: any) => c.req.valid("param").id);\n`,
          "apps/server/src/routes/v1/bad-subpath-valid.ts",
        )
      ).length,
    ).toBe(1);

    expect(
      (
        await lintSnippet(
          "inkade-arch/require-zod-route-params",
          `const GET_FOO_ENDPOINT = { method: "GET", path: "/api/v1/foo/:id" };
app.get(v1Subpath(GET_FOO_ENDPOINT), (c: any) => c.text("ok"));\n`,
          "apps/server/src/routes/v1/bad-subpath-const.ts",
        )
      ).length,
    ).toBe(1);

    expect(
      await lintSnippet(
        "inkade-arch/require-zod-route-params",
        `app.get("/docs", (c: any) => c.text("ok"));\n`,
        "apps/server/src/routes/v1/good-static.ts",
      ),
    ).toEqual([]);

    expect(
      (
        await lintSnippet(
          "inkade-arch/require-zod-route-params",
          `router.get("/embed/command/:id", (c: any) => c.req.param("id"));\n`,
          "apps/server/src/routes/api-v1.ts",
        )
      ).length,
    ).toBe(1);

    expect(
      await lintSnippet(
        "inkade-arch/require-zod-route-params",
        `router.post("/embed/command", zValidate("json", schema), (c: any) => c.req.valid("json"));\n`,
        "apps/server/src/routes/api-v1.ts",
      ),
    ).toEqual([]);
  });

  it("enforces W6-01 UI hygiene rules: no-bare-task-textarea, no-unsafe-text-destructive, no-flow-occupying-hover-opacity, and no-raw-tailwind-palette", async () => {
    const badTaskTextarea = await lintSnippet(
      "inkade-arch/no-bare-task-textarea",
      `export function BadTaskForm() { return <Textarea value="" />; }\n`,
      "apps/web/src/features/tasks/BadTaskForm.tsx",
    );
    expect(badTaskTextarea).toHaveLength(1);
    expect(badTaskTextarea[0]).toContain("RichMarkdownComposer");

    const okNonTaskTextarea = await lintSnippet(
      "inkade-arch/no-bare-task-textarea",
      `export function GoodNoteForm() { return <Textarea value="" />; }\n`,
      "apps/web/src/pages/settings/GoodNoteForm.tsx",
    );
    expect(okNonTaskTextarea).toEqual([]);

    const badTextDestructive = await lintSnippet(
      "inkade-arch/no-unsafe-text-destructive",
      `export function BadErr() { return <p className="text-xs text-destructive hover:text-destructive !text-destructive text-destructive/[0.8]">Err</p>; }\n`,
      "apps/web/src/features/inbox/BadErr.tsx",
    );
    expect(badTextDestructive).toHaveLength(1);

    const badImportantDestructive = await lintSnippet(
      "inkade-arch/no-unsafe-text-destructive",
      `export function BadImp() { return <p className="!text-destructive">Err</p>; }\n`,
      "apps/web/src/features/inbox/BadImp.tsx",
    );
    expect(badImportantDestructive).toHaveLength(1);

    const badBracketOpacityDestructive = await lintSnippet(
      "inkade-arch/no-unsafe-text-destructive",
      `export function BadBracket() { return <p className="text-destructive/[0.8]">Err</p>; }\n`,
      "apps/web/src/features/inbox/BadBracket.tsx",
    );
    expect(badBracketOpacityDestructive).toHaveLength(1);

    const goodTextDestructive = await lintSnippet(
      "inkade-arch/no-unsafe-text-destructive",
      `export function GoodErr() { return <p className="text-xs text-destructive-text bg-destructive text-destructive-foreground">Err</p>; }\n`,
      "apps/web/src/features/inbox/GoodErr.tsx",
    );
    expect(goodTextDestructive).toEqual([]);

    const badFlowHover = await lintSnippet(
      "inkade-arch/no-flow-occupying-hover-opacity",
      `export function BadRow() { return <div className="flex opacity-0 group-hover:opacity-100"><button>Edit</button></div>; }\n`,
      "apps/web/src/features/library/BadRow.tsx",
    );
    expect(badFlowHover).toHaveLength(1);

    const goodAbsoluteHover = await lintSnippet(
      "inkade-arch/no-flow-occupying-hover-opacity",
      `export function GoodRow() { return <div className="pointer-events-none absolute right-1 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100"><button>Edit</button></div>; }\n`,
      "apps/web/src/features/library/GoodRow.tsx",
    );
    expect(goodAbsoluteHover).toEqual([]);

    const goodDecorativeIconHover = await lintSnippet(
      "inkade-arch/no-flow-occupying-hover-opacity",
      `export function GoodLink() { return <span className="pointer-events-none opacity-0 group-hover:opacity-100">↗</span>; }\n`,
      "apps/web/src/features/docs/GoodLink.tsx",
    );
    expect(goodDecorativeIconHover).toEqual([]);

    const badRawPalette = await lintSnippet(
      "inkade-arch/no-raw-tailwind-palette",
      `export function BadBadge() { return <span className="bg-emerald-500/10 text-amber-600">New</span>; }\n`,
      "apps/web/src/features/projects/BadBadge.tsx",
    );
    expect(badRawPalette).toHaveLength(1);

    const goodSemanticTokens = await lintSnippet(
      "inkade-arch/no-raw-tailwind-palette",
      `export function GoodBadge() { return <span className="bg-success-subtle text-warning-text border-border">New</span>; }\n`,
      "apps/web/src/features/projects/GoodBadge.tsx",
    );
    expect(goodSemanticTokens).toEqual([]);

    const allowedPaletteRegistry = await lintSnippet(
      "inkade-arch/no-raw-tailwind-palette",
      `export const PALETTE = "bg-emerald-500 text-amber-600";\n`,
      "packages/ui/src/theme/semantic-palette.ts",
    );
    expect(allowedPaletteRegistry).toEqual([]);
  });
});
