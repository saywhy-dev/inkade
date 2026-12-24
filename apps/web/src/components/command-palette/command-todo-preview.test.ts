import { describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { inkadeI18n, initInkadeI18n } from "@inkade/i18n";
import { parseSuperCommandQuery } from "../../features/shell/super-command-parser.ts";
import { buildContextualCommandActions } from "./command-action-builders.tsx";
import { buildCommandTodoCreateInput } from "./command-todo-intent.ts";

const TODAY = "2026-12-12";
const RAW = "评审产品方案 !p1 #规划 45m";
const SPACE_ID = asSpaceId("spc_daily");

describe("/todo command preview and commit parity", () => {
  test("the action row previews exactly the fields that get persisted", () => {
    initInkadeI18n("en-US");
    const t = inkadeI18n.getFixedT("en-US");
    const actions = buildContextualCommandActions({
      t,
      navigate: () => Promise.resolve(),
      todoQuickAddText: RAW,
      detectedClipUrl: null,
      parsedLive: parseSuperCommandQuery("", TODAY),
      defaultArticleSpace: null,
      todayDate: TODAY,
      searchIsFetching: false,
      filteredSearchHitsCount: 0,
      filteredRecentDocsCount: 0,
      onCreateTodo: () => undefined,
      onCreateArticle: () => undefined,
    });

    const todo = actions.find((action) => action.id.startsWith("add-todo:"));
    expect(todo).toBeDefined();
    expect(todo?.label).toContain("评审产品方案");
    expect(todo?.label).not.toContain("!p1");

    const committed = buildCommandTodoCreateInput({
      rawText: RAW,
      todayDate: TODAY,
      spaceId: SPACE_ID,
    });
    const description = todo?.description ?? "";
    expect(description).toContain(committed.priority?.toUpperCase() ?? "");
    expect(description).toContain(committed.scheduledDate ?? "");
    expect(description).toContain(`${committed.durationMin}m`);
    for (const tag of committed.tags ?? []) expect(description).toContain(`#${tag}`);

    // Commit payload is the clean title plus structured fields, never raw tokens.
    expect(committed.title).toBe("评审产品方案");
    expect(committed.priority).toBe("p1");
    expect(committed.tags).toEqual(["规划"]);
    expect(committed.durationMin).toBe(45);
    expect(committed.parseQuickSyntax).toBe(false);
  });

  test("default date and `@anytime` behave like the visual preview claims", () => {
    initInkadeI18n("en-US");
    const t = inkadeI18n.getFixedT("en-US");
    const build = (rawText: string) =>
      buildContextualCommandActions({
        t,
        navigate: () => Promise.resolve(),
        todoQuickAddText: rawText,
        detectedClipUrl: null,
        parsedLive: parseSuperCommandQuery("", TODAY),
        defaultArticleSpace: null,
        todayDate: TODAY,
        searchIsFetching: false,
        filteredSearchHitsCount: 0,
        filteredRecentDocsCount: 0,
        onCreateTodo: () => undefined,
        onCreateArticle: () => undefined,
      }).find((action) => action.id.startsWith("add-todo:"));

    const defaulted = build("Review specs");
    expect(defaulted?.description).toContain(TODAY);

    const anytime = build("Review specs @anytime");
    expect(anytime?.description).not.toContain(TODAY);
    expect(
      buildCommandTodoCreateInput({ rawText: "Review specs @anytime", todayDate: TODAY, spaceId: SPACE_ID })
        .scheduledDate,
    ).toBeNull();
  });

  test("suppresses create-article fallback in command mode (F-P2-15)", () => {
    initInkadeI18n("en-US");
    const t = inkadeI18n.getFixedT("en-US");
    const actions = buildContextualCommandActions({
      t,
      navigate: () => Promise.resolve(),
      todoQuickAddText: null,
      detectedClipUrl: null,
      isCommandMode: true,
      parsedLive: parseSuperCommandQuery("/", TODAY),
      defaultArticleSpace: null,
      todayDate: TODAY,
      searchIsFetching: false,
      filteredSearchHitsCount: 0,
      filteredRecentDocsCount: 0,
      onCreateTodo: () => undefined,
      onCreateArticle: () => undefined,
    });
    expect(actions.some((action) => action.id.startsWith("create-article:"))).toBe(false);
  });
});
