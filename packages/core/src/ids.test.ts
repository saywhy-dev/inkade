import { describe, expect, test } from "bun:test";
import { todayLocalDateString } from "./dates.ts";
import { stripLeadingDuplicateTitle } from "./document-text.ts";
import {
  DEFAULT_LOCAL_OWNER_ID,
  DEFAULT_SPACE_SLUGS,
  ID_PREFIXES,
  asActorId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityChunkId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asFocusSessionId,
  asLinkId,
  asProjectId,
  asProjectMilestoneId,
  asTaskAssignmentId,
  asTaskId,
  asTaskReminderId,
  asWorkflowStateId,
  asWorkspaceInvitationId,
  createId,
  entityAttachmentIdSchema,
  entityChunkIdSchema,
  entityCommentIdSchema,
  entityPropertySchemaIdSchema,
  entityTagIdSchema,
  focusSessionIdSchema,
  idSchema,
  isPendingExternalThreadId,
  isPrefixedId,
  isSystemSpaceId,
  isValidDailyDate,
  linkIdSchema,
  parseId,
  projectIdSchema,
  projectMilestoneIdSchema,
  singleIdParamSchema,
  taskAssignmentIdSchema,
  taskIdSchema,
  taskReminderIdSchema,
  workflowStateIdSchema,
  workspaceInvitationIdSchema,
} from "./ids.ts";
import { extractSourceDomain } from "./url.ts";

describe("@inkade/core V2 branded IDs & prefix hygiene", () => {
  test("all ID_PREFIXES are unique 2-6 lowercase ASCII letters without obsolete V1 keys", () => {
    const entries = Object.entries(ID_PREFIXES);
    const seen = new Set<string>();
    for (const [key, prefix] of entries) {
      expect(/^[a-z]{2,6}$/.test(prefix)).toBe(true);
      expect(seen.has(prefix)).toBe(false);
      seen.add(prefix);
      expect(key.length).toBeGreaterThan(0);
    }

    const keys = new Set(Object.keys(ID_PREFIXES));
    for (const obsolete of [
      "documentTask",
      "highlight",
      "highlightComment",
      "spacePropertySchema",
      "documentChunk",
    ]) {
      expect(keys.has(obsolete)).toBe(false);
    }
    expect(Object.keys(DEFAULT_SPACE_SLUGS).sort()).toEqual(["daily", "inbox", "research"]);
  });

  test("validates all V2 canonical IDs, casters, and Zod schemas", () => {
    const cases = [
      { prefix: ID_PREFIXES.task, schema: taskIdSchema, cast: asTaskId, expected: "tsk" },
      { prefix: ID_PREFIXES.project, schema: projectIdSchema, cast: asProjectId, expected: "prj" },
      { prefix: ID_PREFIXES.projectMilestone, schema: projectMilestoneIdSchema, cast: asProjectMilestoneId, expected: "mls" },
      { prefix: ID_PREFIXES.workflowState, schema: workflowStateIdSchema, cast: asWorkflowStateId, expected: "wst" },
      { prefix: ID_PREFIXES.taskReminder, schema: taskReminderIdSchema, cast: asTaskReminderId, expected: "rem" },
      { prefix: ID_PREFIXES.focusSession, schema: focusSessionIdSchema, cast: asFocusSessionId, expected: "foc" },
      { prefix: ID_PREFIXES.taskAssignment, schema: taskAssignmentIdSchema, cast: asTaskAssignmentId, expected: "tas" },
      { prefix: ID_PREFIXES.entityTag, schema: entityTagIdSchema, cast: asEntityTagId, expected: "etg" },
      { prefix: ID_PREFIXES.entityAttachment, schema: entityAttachmentIdSchema, cast: asEntityAttachmentId, expected: "eat" },
      { prefix: ID_PREFIXES.entityComment, schema: entityCommentIdSchema, cast: asEntityCommentId, expected: "cmt" },
      { prefix: ID_PREFIXES.entityPropertySchema, schema: entityPropertySchemaIdSchema, cast: asEntityPropertySchemaId, expected: "eps" },
      { prefix: ID_PREFIXES.entityChunk, schema: entityChunkIdSchema, cast: asEntityChunkId, expected: "chk" },
      { prefix: ID_PREFIXES.link, schema: linkIdSchema, cast: asLinkId, expected: "lnk" },
    ] as const;

    for (const item of cases) {
      expect(item.prefix).toBe(item.expected);
      const id = createId(item.prefix);
      expect(id.startsWith(`${item.expected}_`)).toBe(true);
      expect(isPrefixedId(item.prefix, id)).toBe(true);
      expect(parseId(item.prefix, id)).toBe(id);
      expect(item.schema.parse(id)).toBe(id);
      expect(item.schema.safeParse("bad_prefix").success).toBe(false);
      expect<string>(item.cast(`${item.expected}_manual`)).toBe(`${item.expected}_manual`);
      expect(singleIdParamSchema(item.schema).parse({ id })).toEqual({ id });
    }
  });

  test("retained ID helpers, actor classifier, system space check, and calendar date validator work cleanly", () => {
    const docId = createId(ID_PREFIXES.document);
    expect(isPrefixedId(ID_PREFIXES.document, docId)).toBe(true);
    expect(parseId(ID_PREFIXES.document, docId)).toBe(docId);
    expect(() => parseId(ID_PREFIXES.space, docId)).toThrow();

    const invId = createId(ID_PREFIXES.workspaceInvitation);
    expect(workspaceInvitationIdSchema.parse(invId)).toBe(invId);
    expect<string>(asWorkspaceInvitationId("winv_custom")).toBe("winv_custom");

    const schema = idSchema(ID_PREFIXES.document);
    expect(schema.parse(docId)).toBe(docId);
    expect(schema.safeParse("spc_wrong").success).toBe(false);
    expect<string>(asDocumentId("custom_legacy")).toBe("custom_legacy");
    expect(isPrefixedId(ID_PREFIXES.document, "doc_")).toBe(false);

    expect<string>(DEFAULT_LOCAL_OWNER_ID).toBe("usr_local_owner");
    expect<string>(asActorId("tok_abc")).toBe("tok_abc");
    expect<string>(asActorId("usr_abc")).toBe("usr_abc");
    expect(isSystemSpaceId("_system")).toBe(true);
    expect(isSystemSpaceId("spc__system_meta")).toBe(true);
    expect(isSystemSpaceId("spc_normal")).toBe(false);
    expect(isPendingExternalThreadId("thr_pending_1")).toBe(true);
    expect(isPendingExternalThreadId("thr_1")).toBe(false);
    expect(isValidDailyDate("2026-02-28")).toBe(true);
    expect(isValidDailyDate("2026-02-29")).toBe(false);
  });

  test("shared markdown and date helpers normalize titles, domains, and dates", () => {
    expect(stripLeadingDuplicateTitle("# My Title\n\nBody paragraph.", "My Title")).toBe(
      "Body paragraph.",
    );
    expect(stripLeadingDuplicateTitle("# Other Heading\n\nBody", "My Title")).toBe(
      "# Other Heading\n\nBody",
    );
    expect(extractSourceDomain("https://www.example.com/posts/1")).toBe("example.com");
    expect(extractSourceDomain("not-a-url")).toBeNull();
    expect(todayLocalDateString(new Date(2026, 10, 25))).toBe("2026-11-25");
  });
});
