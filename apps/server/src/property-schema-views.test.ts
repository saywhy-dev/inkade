import { afterEach, describe, expect, test } from "bun:test";
import { importMarkdownWithFrontmatter } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  connectMcpClient,
  expectInkadeError,
  makeScopedPrincipal,
  readMcpToolText,
  startTestServer,
} from "./test/harness.ts";

afterEach(cleanupAllTestServers);

describe("V2 Entity Property Schemas, Cursor Query, Zero-Body Schema Discovery, SavedViews & PublicShare Isolation", () => {
  test("manages entityPropertySchemas via REST/MCP, validates document properties, discovers zero-body guidance metadata, and exports schema Frontmatter", async () => {
    const { baseUrl } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    // Upsert space-scoped document property schema via client.propertySchemas
    const schema = await adminSdk.propertySchemas.upsert({
      entityType: "document",
      scopeType: "space",
      scopeId: DEFAULT_SPACE_IDS.research,
      spaceId: DEFAULT_SPACE_IDS.research,
      fields: [
        {
          key: "status",
          label: "Status",
          type: "select",
          options: [
            { value: "draft", label: "Draft", color: "slate" },
            { value: "review", label: "In Review", color: "amber" },
            { value: "done", label: "Done", color: "emerald" },
          ],
          showInTable: true,
          showInCard: true,
          requiredByAgent: true,
        },
        {
          key: "budget",
          label: "Budget",
          type: "number",
          options: [],
          numberFormat: "currency",
          numberUnit: "USD",
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
        {
          key: "dueDate",
          label: "Due Date",
          type: "date",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
        {
          key: "approved",
          label: "Approved",
          type: "checkbox",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: false,
        },
        {
          key: "specUrl",
          label: "Spec URL",
          type: "url",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: false,
        },
      ],
    });
    expect(schema.entityType).toBe("document");
    expect(schema.scopeType).toBe("space");
    expect(schema.scopeId).toBe(DEFAULT_SPACE_IDS.research);
    expect(schema.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(schema.fields).toHaveLength(5);

    const listedSchemas = await adminSdk.propertySchemas.list({
      entityType: "document",
      scopeType: "space",
      scopeId: DEFAULT_SPACE_IDS.research,
    });
    const loaded = listedSchemas.find((s) => s.id === schema.id);
    expect(loaded?.id).toBe(schema.id);
    expect(loaded?.fields.map((f) => f.key)).toEqual([
      "status",
      "budget",
      "dueDate",
      "approved",
      "specUrl",
    ]);

    // Also create a task property schema to test multi-entity schema CRUD + deletion
    const taskSchema = await adminSdk.propertySchemas.upsert({
      entityType: "task",
      scopeType: "workspace",
      scopeId: null,
      fields: [
        {
          key: "storyPoints",
          label: "Story Points",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
    });
    expect(taskSchema.entityType).toBe("task");

    // Seed space guidance doc whose body MUST NOT leak into discoverSchema zero-body metadata
    const guidanceDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Research Authoring Guidance",
      contentMarkdown: "SECRET_GUIDANCE_BODY_DO_NOT_INLINE_IN_DISCOVER_SCHEMA",
    });
    await adminSdk.documents.attestOwner(guidanceDoc.id);
    await adminSdk.spaces.update(DEFAULT_SPACE_IDS.research, {
      guidanceDocId: guidanceDoc.id,
    });

    const discovered = await adminSdk.entities.discoverSchema({
      spaceId: DEFAULT_SPACE_IDS.research,
      includeGuidanceMeta: true,
      includeWorkflowStates: true,
      includePropertySchemas: true,
    });
    expect(discovered.spaces.some((s) => s.id === DEFAULT_SPACE_IDS.research)).toBe(true);
    expect(discovered.propertySchemas?.some((s) => s.id === schema.id)).toBe(true);
    expect(discovered.guidanceDocs?.some((g) => g.guidanceDocId === guidanceDoc.id)).toBe(true);
    expect(JSON.stringify(discovered)).not.toContain(
      "SECRET_GUIDANCE_BODY_DO_NOT_INLINE_IN_DISCOVER_SCHEMA",
    );

    // Invalid property types fail server-side validation
    const invalidRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Bad Budget",
        contentMarkdown: "test",
        properties: { budget: "not-a-number" },
      }),
    });
    expect(invalidRes.status).toBe(400);

    // Coerced create with missing requiredByAgent emits schemaValidation hints
    const partialRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Q4 Architecture RFC",
        contentMarkdown: "# Q4 Architecture\n\nBody copy.",
        tags: ["rfc"],
        properties: {
          budget: "4200",
          dueDate: "2026-12-01",
          approved: "true",
          specUrl: "https://example.com/rfc",
          systemRole: "should-be-stripped-on-export",
        },
      }),
    });
    expect(partialRes.status).toBe(201);
    const partialJson = (await partialRes.json()) as {
      document: { id: string; properties: Record<string, unknown> };
      schemaValidation?: { missingRequired: string[] };
    };
    expect(partialJson.document.properties.budget).toBe(4200);
    expect(partialJson.document.properties.approved).toBe(true);
    expect(partialJson.schemaValidation?.missingRequired).toEqual(["status"]);

    // Export Markdown preserves YAML Frontmatter with schema key ordering & skips internal keys
    const exportRes = await fetch(
      `${baseUrl}/api/v1/documents/${partialJson.document.id}/export?format=markdown`,
    );
    expect(exportRes.status).toBe(200);
    const exportedMd = await exportRes.text();
    expect(exportedMd).toContain("budget: 4200");
    expect(exportedMd).toContain("dueDate: 2026-12-01");
    expect(exportedMd).not.toContain("systemRole");
    const reimported = importMarkdownWithFrontmatter(exportedMd);
    expect(reimported.title).toBe("Q4 Architecture RFC");
    expect(reimported.properties.budget).toBe(4200);
    expect(reimported.properties.approved).toBe(true);

    // Scoped agent token with MCP uses discover_schema + query_entities + upsert_document
    const tokenRes = await adminSdk.tokens.create({
      name: "research-schema-agent",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const mcpConn = await connectMcpClient(baseUrl, {
      name: "inkade-p42-mcp",
      token: tokenRes.rawToken,
    });
    const mcpClient = mcpConn.client;
    try {
      const schemaTool = await mcpClient.callTool({
        name: "discover_schema",
        arguments: {
          spaceId: DEFAULT_SPACE_IDS.research,
          entityType: "document",
          includeGuidanceMeta: true,
          includePropertySchemas: true,
        },
      });
      expect(schemaTool.isError).not.toBe(true);
      const rawSchemaText = readMcpToolText(schemaTool);
      expect(rawSchemaText).not.toContain("SECRET_GUIDANCE_BODY_DO_NOT_INLINE_IN_DISCOVER_SCHEMA");
      const parsedSchema = JSON.parse(rawSchemaText) as {
        propertySchemas?: Array<{ id: string; fields: Array<{ key: string }> }>;
        guidanceDocs?: Array<{ guidanceDocId: string; ownerAttested: boolean }>;
      };
      expect(
        parsedSchema.propertySchemas?.some(
          (s) => s.id === schema.id && s.fields.some((f) => f.key === "status"),
        ),
      ).toBe(true);
      expect(
        parsedSchema.guidanceDocs?.some(
          (g) => g.guidanceDocId === guidanceDoc.id && g.ownerAttested === true,
        ),
      ).toBe(true);

      const mcpDocTool = await mcpClient.callTool({
        name: "upsert_document",
        arguments: {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Agent Typed Doc",
          contentMarkdown: "Created via MCP",
          properties: { status: "review", budget: 1800 },
        },
      });
      expect(mcpDocTool.isError).not.toBe(true);
      const createdPayload = JSON.parse(readMcpToolText(mcpDocTool)) as {
        document: { id: string; properties: Record<string, unknown> };
        schemaValidation?: { missingRequired: string[] };
      };
      expect(createdPayload.document.properties.status).toBe("review");
      expect(createdPayload.schemaValidation).toBeUndefined();

      // Unauthorized Inbox space schema discovery fails with scope error
      const deniedSchema = await mcpClient.callTool({
        name: "discover_schema",
        arguments: { spaceId: DEFAULT_SPACE_IDS.inbox },
      });
      expect(deniedSchema.isError).toBe(true);
    } finally {
      await mcpConn.close();
    }

    // Delete schema clears fields on that scope schema
    await adminSdk.propertySchemas.delete(taskSchema.id);
    const taskSchemasAfter = await adminSdk.propertySchemas.list({ entityType: "task" });
    const deletedSchema = taskSchemasAfter.find((s) => s.id === taskSchema.id);
    expect(deletedSchema?.fields ?? []).toEqual([]);
  });

  test("supports cursor pagination on entities.query and multi-entity SavedView layouts with Scope & PublicShare isolation", async () => {
    const { baseUrl } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    // Multi-entity SavedViews: document board view + task/project SavedViews
    const savedDocView = await adminSdk.savedViews.create({
      targetEntityType: "document",
      name: "Research Kanban Board",
      displayMode: "board",
      groupByField: "status",
      visibleColumns: ["title", "status", "budget"],
      columnWidths: { title: 320, status: 140, budget: 120 },
      sortRules: [{ field: "budget", dir: "desc" }],
      filter: { targetEntityType: "document", spaceId: DEFAULT_SPACE_IDS.research, viewMode: "board" },
    });
    expect(savedDocView.targetEntityType).toBe("document");
    expect(savedDocView.displayMode).toBe("board");
    expect(savedDocView.groupByField).toBe("status");
    expect(savedDocView.visibleColumns).toEqual(["title", "status", "budget"]);
    expect(savedDocView.columnWidths).toEqual({ title: 320, status: 140, budget: 120 });
    expect(savedDocView.sortRules).toEqual([{ field: "budget", dir: "desc" }]);

    const updatedView = await adminSdk.savedViews.update(savedDocView.id, {
      displayMode: "table",
      columnWidths: { title: 400 },
    });
    expect(updatedView.displayMode).toBe("table");
    expect(updatedView.columnWidths).toEqual({ title: 400 });

    const savedTaskView = await adminSdk.savedViews.create({
      targetEntityType: "task",
      name: "Research Sprint Tasks",
      displayMode: "table",
      filter: {
        targetEntityType: "task",
        taskFilter: { spaceId: DEFAULT_SPACE_IDS.research, status: "open" },
      },
    });
    expect(savedTaskView.targetEntityType).toBe("task");

    const savedProjectView = await adminSdk.savedViews.create({
      targetEntityType: "project",
      name: "Active Research Projects",
      displayMode: "grid",
      filter: { targetEntityType: "project", spaceId: DEFAULT_SPACE_IDS.research },
    });
    expect(savedProjectView.targetEntityType).toBe("project");

    // Seed Research + Inbox entities (docs, tasks, project) and active/revoked share links
    const docShared = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Shared Item One",
      contentMarkdown: "Shared details",
      tags: ["public-item"],
      properties: { status: "done", budget: 2500, _internalSecret: "do-not-expose" },
    });
    const docPrivate = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Confidential Unshared Note",
      contentMarkdown: "Private financial notes",
      tags: ["public-item"],
      properties: { status: "done", budget: 9999 },
    });
    const docRevoked = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Previously Shared Revoked Note",
      contentMarkdown: "Revoked",
      tags: ["public-item"],
      properties: { status: "done", budget: 5000 },
    });
    const docInbox = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Inbox Private Doc",
      contentMarkdown: "Inbox only",
      properties: { budget: 777 },
    });
    const projectResearch = await adminSdk.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Research Kernel Project",
      keyPrefix: "RKP",
    });
    const taskResearch = await adminSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId: projectResearch.id,
      title: "Validate queryEntities pagination",
    });
    const taskInbox = await adminSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Private Inbox Task",
    });

    const viewYaml = `mode: table\nspaceId: ${DEFAULT_SPACE_IDS.research}\ntag: public-item\ncolumns:\n  - title\n  - status\n  - budget`;
    const docHost = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Public Dashboard",
      contentMarkdown: `# Live Overview\n\n\`\`\`inkade-view\n${viewYaml}\n\`\`\`\n`,
    });

    const hostShare = await adminSdk.shareLinks.create({ documentId: docHost.id });
    const sharedItemLink = await adminSdk.shareLinks.create({ documentId: docShared.id });
    const revokedLink = await adminSdk.shareLinks.create({ documentId: docRevoked.id });
    await adminSdk.shareLinks.revoke(revokedLink.id);

    // Scoped token only permitted on Research space
    const researchToken = await adminSdk.tokens.create({
      name: "research-reader",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: researchToken.rawToken });

    // Cursor pagination across research docs via entities.query (limit = 2)
    const page1 = await scopedSdk.entities.query({
      entityTypes: ["document"],
      spaceId: DEFAULT_SPACE_IDS.research,
      limit: 2,
    });
    expect(page1.items).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await scopedSdk.entities.query({
      entityTypes: ["document"],
      spaceId: DEFAULT_SPACE_IDS.research,
      cursor: page1.nextCursor ?? undefined,
      limit: 10,
    });
    const combinedDocIds = [
      ...page1.items.map((item) => item.id),
      ...page2.items.map((item) => item.id),
    ];
    expect(combinedDocIds).toContain(docShared.id);
    expect(combinedDocIds).toContain(docPrivate.id);
    expect(combinedDocIds).not.toContain(docInbox.id);

    // Multi-entity query returns authorized Research tasks & projects while hiding Inbox items
    const multiEntity = await scopedSdk.entities.query({
      entityTypes: ["task", "project"],
      limit: 20,
    });
    const multiIds = multiEntity.items.map((item) => item.id);
    expect(multiIds).toContain(projectResearch.id);
    expect(multiIds).toContain(taskResearch.id);
    expect(multiIds).not.toContain(taskInbox.id);

    const scopedQuery = await scopedSdk.views.query({ mode: "table" });
    const scopedIds = scopedQuery.documents.map((d) => d.id);
    expect(scopedIds).toContain(docShared.id);
    expect(scopedIds).toContain(docPrivate.id);
    expect(scopedIds).not.toContain(docInbox.id);

    await expectInkadeError(scopedSdk.views.query({ spaceId: DEFAULT_SPACE_IDS.inbox }), {
      status: 404,
      code: "NOT_FOUND",
    });

    // PublicShare MUST only include docShared (active share link), never docPrivate or docRevoked
    const publicShare = await adminSdk.shareLinks.getPublic(hostShare.token);
    expect(publicShare.embeddedViews).toBeDefined();
    const snapshot = publicShare.embeddedViews?.[viewYaml];
    expect(snapshot).toBeDefined();
    expect(snapshot?.documents.map((d) => d.id)).toEqual([docShared.id]);
    expect(snapshot?.documents[0]?.publicShareToken).toBe(sharedItemLink.token);
    expect(snapshot?.documents[0]?.properties?._internalSecret).toBeUndefined();
    expect(snapshot?.documents.map((d) => d.id)).not.toContain(docPrivate.id);
    expect(snapshot?.documents.map((d) => d.id)).not.toContain(docRevoked.id);
  });

  async function seedDiscoverIsolationFixture(adminSdk: ReturnType<typeof createInkadeClient>) {
    const secretSpace = await adminSdk.spaces.create({ name: "Classified Vault", defaultKind: "article" });
    const secretProject = await adminSdk.projects.create({
      spaceId: secretSpace.id,
      name: "Classified Project",
      keyPrefix: "CLV",
    });
    const secretSpaceState = await adminSdk.workflows.createState({
      scopeType: "space",
      scopeId: secretSpace.id,
      name: "Secret Stage",
      category: "started",
    });
    const secretProjectState = await adminSdk.workflows.createState({
      scopeType: "project",
      scopeId: secretProject.id,
      name: "Secret Project Stage",
      category: "started",
    });
    const secretSchema = await adminSdk.propertySchemas.upsert({
      entityType: "document",
      scopeType: "project",
      scopeId: secretProject.id,
      spaceId: secretSpace.id,
      fields: [{ key: "clearance", label: "Clearance", type: "text", options: [] }],
    });
    const secretGuidance = await adminSdk.documents.create({
      spaceId: secretSpace.id,
      kind: "article",
      title: "Secret Guidance Doc",
      contentMarkdown: "Confidential procedural guidance",
    });
    await adminSdk.documents.attestOwner(secretGuidance.id);
    const publicProject = await adminSdk.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Public Research Project",
      keyPrefix: "PRP",
    });
    await adminSdk.projects.update(publicProject.id, { guidanceDocId: secretGuidance.id });
    return { secretSpace, secretSpaceState, secretProjectState, secretSchema, secretGuidance };
  }

  test("P1-1: discover_schema isolates hidden space/project states, schemas, guidance, allowedEntityTypes: [], and ?spaceId= oracle", async () => {
    const { baseUrl } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });
    const fixture = await seedDiscoverIsolationFixture(adminSdk);

    const { rawToken: scopedToken } = await adminSdk.tokens.create({
      name: "p1-1-scoped-discover",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        allowedEntityTypes: ["workflow_state", "entity_property_schema", "document", "project", "space"],
      },
    });
    const { rawToken: emptyTypesToken } = await adminSdk.tokens.create({
      name: "p1-1-empty-types",
      scope: { permission: "read", spaceIds: [DEFAULT_SPACE_IDS.research], allowedEntityTypes: [] },
    });

    const mcpConn = await connectMcpClient(baseUrl, { name: "p1-1-mcp", token: scopedToken });
    try {
      const discoverRes = await mcpConn.client.callTool({ name: "discover_schema", arguments: {} });
      expect(discoverRes.isError).not.toBe(true);
      const discovered = JSON.parse(readMcpToolText(discoverRes)) as {
        workflowStates?: Array<{ id: string }>;
        propertySchemas?: Array<{ id: string }>;
        guidanceDocs?: Array<{ guidanceDocId: string }>;
      };
      expect(discovered.workflowStates?.some((s) => s.id === fixture.secretSpaceState.id)).toBe(false);
      expect(discovered.workflowStates?.some((s) => s.id === fixture.secretProjectState.id)).toBe(false);
      expect(discovered.propertySchemas?.some((s) => s.id === fixture.secretSchema.id)).toBe(false);
      expect(discovered.guidanceDocs?.some((g) => g.guidanceDocId === fixture.secretGuidance.id)).toBe(false);
    } finally {
      await mcpConn.close();
    }

    const emptyHttp = await fetch(`${baseUrl}/api/v1/schema/discover`, {
      headers: { authorization: `Bearer ${emptyTypesToken}` },
    });
    expect(emptyHttp.status).toBe(200);
    const emptyPayload = (await emptyHttp.json()) as Record<string, unknown[]>;
    expect(emptyPayload.spaces).toEqual([]);
    expect(emptyPayload.entityTypes).toEqual([]);
    expect(emptyPayload.workflowStates).toEqual([]);
    expect(emptyPayload.propertySchemas).toEqual([]);
    expect(emptyPayload.guidanceDocs).toEqual([]);

    const hiddenSpaceHttp = await fetch(`${baseUrl}/api/v1/schema/discover?spaceId=${fixture.secretSpace.id}`, {
      headers: { authorization: `Bearer ${scopedToken}` },
    });
    const missingSpaceHttp = await fetch(`${baseUrl}/api/v1/schema/discover?spaceId=spc_does_not_exist`, {
      headers: { authorization: `Bearer ${scopedToken}` },
    });
    expect(hiddenSpaceHttp.status).toBe(404);
    expect(missingSpaceHttp.status).toBe(404);
    const hiddenBody = (await hiddenSpaceHttp.json()) as { error?: { code?: string; message?: string } };
    const missingBody = (await missingSpaceHttp.json()) as { error?: { code?: string; message?: string } };
    expect(hiddenBody.error?.code).toBe("NOT_FOUND");
    expect(missingBody.error?.code).toBe("NOT_FOUND");
    expect(hiddenBody.error?.message).toBe(`Space "${fixture.secretSpace.id}" not found`);
    expect(missingBody.error?.message).toBe('Space "spc_does_not_exist" not found');
  });

  test("P2-1: GuidanceService honors project entity tags via entityTagRepo on resolveGuidance and listGuidanceMetadata", async () => {
    const { baseUrl, instance } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });
    const taggedProj = await adminSdk.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Tagged Guidance Project",
      keyPrefix: "TGP",
    });
    const untaggedProj = await adminSdk.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Untagged Guidance Project",
      keyPrefix: "UGP",
    });
    const taggedDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tagged Ops Playbook",
      contentMarkdown: "Follow ops rules carefully.",
      tags: ["ops-guide"],
    });
    const untaggedDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Untagged Playbook",
      contentMarkdown: "Internal untagged guidance.",
    });
    await adminSdk.documents.attestOwner(taggedDoc.id);
    await adminSdk.documents.attestOwner(untaggedDoc.id);
    await adminSdk.projects.update(taggedProj.id, { guidanceDocId: taggedDoc.id });
    await adminSdk.projects.update(untaggedProj.id, { guidanceDocId: untaggedDoc.id });
    await instance.repos.entityTag.attachTag(
      DEFAULT_WORKSPACE_ID,
      DEFAULT_SPACE_IDS.research,
      { entityType: "project", entityId: taggedProj.id },
      "ops-guide",
    );

    const taggedPrincipal = makeScopedPrincipal({
      spaceIds: [DEFAULT_SPACE_IDS.research],
      allowedEntityTypes: ["project", "document", "space"],
      tagAllowlist: ["ops-guide"],
    });
    const resolved = await instance.services.guidance.resolveGuidance(taggedPrincipal, {
      projectId: taggedProj.id,
    });
    expect(resolved.layers.some((layer) => layer.scopeId === taggedProj.id)).toBe(true);
    await expectInkadeError(
      instance.services.guidance.resolveGuidance(taggedPrincipal, { projectId: untaggedProj.id }),
      { status: 404, code: "NOT_FOUND" },
    );
    const meta = await instance.services.guidance.listGuidanceMetadata(taggedPrincipal, [
      DEFAULT_SPACE_IDS.research,
    ]);
    expect(meta.some((entry) => entry.scopeId === taggedProj.id)).toBe(true);
    expect(meta.some((entry) => entry.scopeId === untaggedProj.id)).toBe(false);
  });
});
