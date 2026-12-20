import { describe, expect, test } from "bun:test";
import {
  inkadeQueryKeys,
  type EntityCommentsListFilter,
  type EntityLinksListFilter,
  type TaskListFilter,
} from "./query-keys.ts";

const taskFilter = {
  spaceId: undefined,
  includeCompleted: undefined,
  includeTrashed: undefined,
  limit: undefined,
  cursor: undefined,
  q: undefined,
} satisfies TaskListFilter;

const taskFilterWithValues = {
  spaceId: undefined,
  includeCompleted: false,
  includeTrashed: true,
  limit: 25,
  cursor: "cur_1",
  q: "plan",
} satisfies TaskListFilter;

const commentsFilter = {
  targetType: undefined,
  spaceId: undefined,
  status: undefined,
  limit: undefined,
  offset: undefined,
  query: undefined,
} satisfies EntityCommentsListFilter;

const linksFilter = {
  srcType: undefined,
  srcId: undefined,
  includeUnresolved: undefined,
  limit: undefined,
} satisfies EntityLinksListFilter;

// The filter is a pure alias of the contract input, so unknown keys must be a compile error.
// @ts-expect-error `bogus` is not part of `ListEntityLinksQueryInput`
const linksFilterTypo: EntityLinksListFilter = { bogus: 1 };

describe("packages/sdk query keys client filters", () => {
  test("explicit undefined fields satisfy exactOptionalPropertyTypes and keys stay stable", () => {
    expect(inkadeQueryKeys.tasks(taskFilter)).toEqual(["inkade", "tasks", taskFilter]);
    expect(inkadeQueryKeys.infiniteTasks(taskFilter)).toEqual([
      "inkade",
      "tasks",
      taskFilter,
      "infinite",
    ]);
    expect(inkadeQueryKeys.tasks(taskFilterWithValues)).toEqual([
      "inkade",
      "tasks",
      taskFilterWithValues,
    ]);
    expect(inkadeQueryKeys.entityComments(commentsFilter)).toEqual([
      "inkade",
      "entity-comments",
      commentsFilter,
    ]);
    expect(inkadeQueryKeys.entityLinks(linksFilter)).toEqual([
      "inkade",
      "entity-links",
      linksFilter,
    ]);
    expect(inkadeQueryKeys.entityLinks(linksFilterTypo)).toEqual([
      "inkade",
      "entity-links",
      linksFilterTypo,
    ]);
  });
});
