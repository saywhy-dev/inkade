import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "../ids.ts";
import {
  accountSessionIdParamSchema,
  attachmentUploadJsonBodySchema,
  audioMultipartMetadataSchema,
  changePasswordBodySchema,
  createWorkspaceInvitationBodySchema,
  invitationTokenParamSchema,
  projectScopeRulePatchSchema,
  workspaceGraphRouteQuerySchema,
  workspaceIdParamSchema,
  workspaceInvitationParamSchema,
  workspaceMemberParamSchema,
} from "./workspace-system.ts";

describe("Domain Slice C workspace-system validators", () => {
  test("createWorkspaceInvitationBodySchema defaults omitted email/role and rejects invalid emails", () => {
    const minimal = createWorkspaceInvitationBodySchema.parse({});
    expect(minimal).toEqual({ email: "", role: "editor" });

    const full = createWorkspaceInvitationBodySchema.parse({
      email: "  teammate@example.com  ",
      role: "admin",
      expiresInHours: 48,
      expiresInDays: 2,
    });
    expect(full).toEqual({
      email: "teammate@example.com",
      role: "admin",
      expiresInHours: 48,
      expiresInDays: 2,
    });

    expect(
      createWorkspaceInvitationBodySchema.safeParse({ email: "not-an-email" }).success,
    ).toBe(false);
    expect(
      createWorkspaceInvitationBodySchema.safeParse({ role: "superuser" }).success,
    ).toBe(false);
    expect(
      createWorkspaceInvitationBodySchema.safeParse({ expiresInDays: 31 }).success,
    ).toBe(false);
    expect(
      createWorkspaceInvitationBodySchema.safeParse({ expiresInHours: 0 }).success,
    ).toBe(false);
  });

  test("accountSessionIdParamSchema accepts safe session IDs and rejects path/control characters", () => {
    expect(accountSessionIdParamSchema.parse({ sessionId: "  sess_abc-123  " })).toEqual({
      sessionId: "sess_abc-123",
    });
    for (const sessionId of ["", "   ", "sess/123", "sess\\123", "sess\n123", "sess\0id"]) {
      expect(accountSessionIdParamSchema.safeParse({ sessionId }).success).toBe(false);
    }
  });

  test("account/workspace parameter and password schemas enforce branded ID and token bounds", () => {
    expect(
      changePasswordBodySchema.parse({
        currentPassword: "old-password",
        newPassword: "new-password-123",
        revokeOtherSessions: true,
      }),
    ).toEqual({
      currentPassword: "old-password",
      newPassword: "new-password-123",
      revokeOtherSessions: true,
    });
    expect(
      changePasswordBodySchema.safeParse({
        currentPassword: "old-password",
        newPassword: "short",
      }).success,
    ).toBe(false);

    expect(workspaceIdParamSchema.safeParse({ id: "ws_acme" }).success).toBe(true);
    expect(workspaceIdParamSchema.safeParse({ id: "spc_wrong_prefix" }).success).toBe(false);

    expect(
      workspaceMemberParamSchema.safeParse({ id: "ws_acme", userId: "usr_123" }).success,
    ).toBe(true);
    expect(
      workspaceMemberParamSchema.safeParse({ id: "ws_acme", userId: "usr/123" }).success,
    ).toBe(false);

    expect(
      workspaceInvitationParamSchema.safeParse({
        id: "ws_acme",
        invitationId: "winv_123",
      }).success,
    ).toBe(true);
    expect(
      workspaceInvitationParamSchema.safeParse({
        id: "ws_acme",
        invitationId: "bad_inv",
      }).success,
    ).toBe(false);

    expect(invitationTokenParamSchema.safeParse({ token: "invite-token-123" }).success).toBe(true);
    expect(invitationTokenParamSchema.safeParse({ token: "short" }).success).toBe(false);
  });

  test("projectScopeRulePatchSchema allows partial patches and rejects invalid fields", () => {
    expect(projectScopeRulePatchSchema.parse({})).toEqual({
      writableSpaceIds: [],
      readonlySpaceIds: [],
      priority: 0,
    });
    expect(projectScopeRulePatchSchema.parse({ priority: 3, pattern: "inkade" })).toEqual({
      priority: 3,
      pattern: "inkade",
      writableSpaceIds: [],
      readonlySpaceIds: [],
    });
    expect(projectScopeRulePatchSchema.safeParse({ priority: 1.5 }).success).toBe(false);
    expect(projectScopeRulePatchSchema.safeParse({ matchType: "invalid" }).success).toBe(false);
  });

  test("attachmentUploadJsonBodySchema extension validates metadata and document binding", () => {
    const valid = attachmentUploadJsonBodySchema.parse({
      filename: "note.txt",
      mimeType: "text/plain",
      contentBase64: "aGVsbG8=",
      documentId: "doc_123",
      entityType: "document",
      entityId: "doc_123",
      role: "inline",
    });
    expect(valid.documentId).toBe(asDocumentId("doc_123"));
    expect(valid.mimeType).toBe("text/plain");

    expect(
      attachmentUploadJsonBodySchema.parse({
        filename: "note.txt",
        contentBase64: "aGVsbG8=",
        documentId: null,
      }).mimeType,
    ).toBe("application/octet-stream");

    expect(
      attachmentUploadJsonBodySchema.safeParse({
        filename: "",
        contentBase64: "aGVsbG8=",
      }).success,
    ).toBe(false);
    expect(
      attachmentUploadJsonBodySchema.safeParse({
        filename: "note.txt",
        contentBase64: "",
      }).success,
    ).toBe(false);
    expect(
      attachmentUploadJsonBodySchema.safeParse({
        filename: "note.txt",
        contentBase64: "aGVsbG8=",
        documentId: "bad_doc",
      }).success,
    ).toBe(false);
    expect(
      attachmentUploadJsonBodySchema.safeParse({
        filename: "note.txt",
        contentBase64: "aGVsbG8=",
        entityType: "not_an_entity",
      }).success,
    ).toBe(false);
  });

  test("audioMultipartMetadataSchema accepts partial multipart metadata and rejects invalid values", () => {
    expect(audioMultipartMetadataSchema.parse({})).toEqual({ mode: "raw_only", target: "clip" });

    const valid = audioMultipartMetadataSchema.parse({
      target: "clip",
      mode: "merge_notes",
      languageHint: "zh-en",
      language: "zh-CN",
      title: "Voice memo",
      userNotesMarkdown: "notes",
      spaceId: "spc_inbox",
      documentId: "doc_123",
      targetDocumentId: "doc_456",
      dailyDate: "2026-12-18",
      transcriptionModel: "whisper-1",
    });
    expect(valid.mode).toBe("merge_notes");
    expect(valid.languageHint).toBe("zh-en");

    expect(audioMultipartMetadataSchema.safeParse({ mode: "invalid_mode" }).success).toBe(false);
    expect(audioMultipartMetadataSchema.safeParse({ target: "invalid_target" }).success).toBe(false);
    expect(audioMultipartMetadataSchema.safeParse({ languageHint: "fr" }).success).toBe(false);
    expect(audioMultipartMetadataSchema.safeParse({ spaceId: "bad_space" }).success).toBe(false);
    expect(audioMultipartMetadataSchema.safeParse({ dailyDate: "not-a-date" }).success).toBe(false);
  });

  test("workspaceGraphRouteQuerySchema accepts single, CSV, and repeated entityTypes query values", () => {
    expect(workspaceGraphRouteQuerySchema.parse({ entityTypes: "document" })).toEqual({
      entityTypes: ["document"],
    });
    expect(workspaceGraphRouteQuerySchema.parse({ entityTypes: "document,task" })).toEqual({
      entityTypes: ["document", "task"],
    });
    expect(
      workspaceGraphRouteQuerySchema.parse({ entityTypes: " document , ,task , project " }),
    ).toEqual({ entityTypes: ["document", "task", "project"] });
    expect(workspaceGraphRouteQuerySchema.parse({ entityTypes: ["document", "task"] })).toEqual({
      entityTypes: ["document", "task"],
    });
    expect(
      workspaceGraphRouteQuerySchema.parse({ entityTypes: ["document", "task,project"] }),
    ).toEqual({ entityTypes: ["document", "task", "project"] });
    expect(workspaceGraphRouteQuerySchema.parse({})).toEqual({});

    const full = workspaceGraphRouteQuerySchema.parse({
      spaceId: asSpaceId("spc_inbox"),
      entityTypes: "document,task",
      kind: "article",
      tag: "work",
      includeSemantic: "false",
      includeIsolated: "true",
      semanticThreshold: "0.5",
    });
    expect(full).toEqual({
      spaceId: asSpaceId("spc_inbox"),
      entityTypes: ["document", "task"],
      kind: "article",
      tag: "work",
      includeSemantic: false,
      includeIsolated: true,
      semanticThreshold: 0.5,
    });

    for (const invalid of ["", " , , ", "document,unknown_type", "custom:widgets", ["document", 1], 123]) {
      expect(workspaceGraphRouteQuerySchema.safeParse({ entityTypes: invalid }).success).toBe(false);
    }
    expect(
      workspaceGraphRouteQuerySchema.safeParse({
        entityTypes: Array.from({ length: 21 }, () => "document"),
      }).success,
    ).toBe(false);
    expect(workspaceGraphRouteQuerySchema.safeParse({ spaceId: "bad_space" }).success).toBe(false);
    expect(workspaceGraphRouteQuerySchema.safeParse({ semanticThreshold: "1.5" }).success).toBe(
      false,
    );
  });
});
