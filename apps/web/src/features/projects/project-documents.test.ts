import { describe, expect, it } from "bun:test";
import { asDocumentId, asProjectId, type CreateDocumentInput, type EntityLinkRecord } from "@inkade/core";
import {
  buildProjectMainDocumentInput,
  buildProjectRelatedDocumentLink,
  createAndBindProjectMainDocument,
  isProjectDocumentLink,
  selectProjectRelatedDocumentIds,
} from "./project-documents.ts";
import { makeTestProject, WEB_TEST_ISO } from "../../test-utils/factories.ts";

function makeLink(params: {
  readonly id: string;
  readonly srcType: EntityLinkRecord["srcType"];
  readonly srcId: string;
  readonly dstType: EntityLinkRecord["dstType"];
  readonly dstId: string | null;
  readonly relationKind: EntityLinkRecord["relationKind"];
}): EntityLinkRecord {
  return {
    id: params.id as EntityLinkRecord["id"],
    workspaceId: makeTestProject().workspaceId,
    srcType: params.srcType,
    srcId: params.srcId,
    srcSpaceId: makeTestProject().spaceId,
    dstType: params.dstType,
    dstId: params.dstId,
    dstSpaceId: null,
    dstUnresolvedKey: null,
    relationKind: params.relationKind,
    anchor: null,
    reanchorStatus: "anchored",
    version: 1,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
  };
}

describe("project campaign document helpers", () => {
  it("builds a Space-scoped main document input from the project identity", () => {
    const project = makeTestProject({ name: "Launch", summary: "Ship the beta" });
    expect(buildProjectMainDocumentInput(project, "Untitled")).toEqual({
      spaceId: project.spaceId,
      kind: "article",
      title: "Launch",
      contentMarkdown: "# Launch\n\nShip the beta\n\n",
    });
  });

  it("creates, binds, and relates the project main document in one sequence", async () => {
    const project = makeTestProject({ name: "Launch" });
    const createdId = asDocumentId("doc_main_created");
    const calls: string[] = [];
    const created = await createAndBindProjectMainDocument(project, "Untitled", {
      createDocument: (input: CreateDocumentInput) => {
        calls.push(`create:${input.kind}:${input.spaceId}`);
        return Promise.resolve({ id: createdId });
      },
      updateProject: (patch) => {
        calls.push(`patch:${patch.descriptionDocId}`);
        return Promise.resolve();
      },
      linkDocument: (documentId) => {
        calls.push(`link:${documentId}`);
        return Promise.resolve();
      },
    });
    expect(created).toBe(createdId);
    expect(calls).toEqual([
      `create:article:${project.spaceId}`,
      `patch:${createdId}`,
      `link:${createdId}`,
    ]);
  });

  it("always writes project -> document EntityLinks and keeps only that direction", () => {
    const project = makeTestProject();
    const docId = asDocumentId("doc_related_1");
    expect(buildProjectRelatedDocumentLink(project.id, docId)).toMatchObject({
      srcType: "project",
      srcId: project.id,
      dstType: "document",
      dstId: docId,
      relationKind: "relates_to",
    });

    const projectLink = makeLink({
      id: "lnk_1",
      srcType: "project",
      srcId: project.id,
      dstType: "document",
      dstId: docId,
      relationKind: "relates_to",
    });
    const reverseLink = makeLink({
      id: "lnk_2",
      srcType: "document",
      srcId: docId,
      dstType: "project",
      dstId: project.id,
      relationKind: "relates_to",
    });
    const duplicate = makeLink({
      id: "lnk_3",
      srcType: "project",
      srcId: project.id,
      dstType: "document",
      dstId: docId,
      relationKind: "governs",
    });

    expect(isProjectDocumentLink(projectLink)).toBe(true);
    expect(isProjectDocumentLink(reverseLink)).toBe(false);
    expect(selectProjectRelatedDocumentIds([projectLink, reverseLink, duplicate])).toEqual([docId]);
    expect(asProjectId(project.id)).toBe(project.id);
  });
});
