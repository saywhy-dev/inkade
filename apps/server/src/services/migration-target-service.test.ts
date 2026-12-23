import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ADMIN_USER_SCOPE,
  asUserId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeApp, type InkadeAppInstance } from "../app.ts";
import type { Principal } from "../types.ts";
import { MigrationTargetService } from "./migration-target-service.ts";

const TEMP_DIRS: string[] = [];
const APPS: InkadeAppInstance[] = [];
const PRINCIPAL: Principal = {
  kind: "user",
  userId: asUserId("usr_owner"),
  workspaceId: "ws_default" as Principal["workspaceId"],
  workspaceRole: "owner",
  scope: ADMIN_USER_SCOPE,
  actorType: "human",
  actorId: asUserId("usr_owner"),
};

function startApp(): InkadeAppInstance {
  const dir = mkdtempSync(join(tmpdir(), "inkade-p1-17-preflight-"));
  TEMP_DIRS.push(dir);
  const app = createInkadeApp({
    dbPath: join(dir, "inkade.db"),
    dataDir: dir,
    localAutoAuth: true,
  });
  APPS.push(app);
  return app;
}

afterEach(() => {
  delete process.env.INKADE_SKIP_SEED;
  while (APPS.length > 0) APPS.pop()?.close();
  while (TEMP_DIRS.length > 0) rmSync(TEMP_DIRS.pop()!, { recursive: true, force: true });
});

describe("P1-17 server-authoritative migration target preflight", () => {
  test("INKADE_SKIP_SEED=true starts a truly empty target with the workspace shell intact", async () => {
    process.env.INKADE_SKIP_SEED = "true";
    const app = startApp();
    await app.ready;
    const service = new MigrationTargetService(app.kernel);
    const preflight = await service.preflight(PRINCIPAL);
    expect(preflight.state).toBe("truly_empty");
    expect(preflight.pristineSeedDocuments).toHaveLength(0);
    expect(await app.kernel.workspaceAuth.listSpaces(PRINCIPAL.workspaceId)).toHaveLength(4);
  });

  test("owner setup on an INKADE_SKIP_SEED target stays unseeded", async () => {
    process.env.INKADE_SKIP_SEED = "true";
    const app = startApp();
    await app.ready;
    const response = await app.services.bootstrap.setupOwner(
      { name: "Owner", email: "owner@example.com", password: "correct-horse-battery" },
      new Headers(),
    );
    expect(response.status).toBe(201);
    expect(
      (await app.kernel.proseTree.listDocuments(PRINCIPAL.workspaceId, { limit: null })).length,
    ).toBe(0);
    expect(await app.kernel.proseTree.listDocumentSeedIdentities(PRINCIPAL.workspaceId)).toHaveLength(0);
  });

  test("purge re-verifies fingerprints inside the transaction and refuses an edited seed", async () => {
    const app = startApp();
    await app.ready;
    const service = new MigrationTargetService(app.kernel);
    const preflight = await service.preflight(PRINCIPAL);
    expect(preflight.state).toBe("pristine_seeded_only");
    const welcome = preflight.pristineSeedDocuments.find(
      (seed) => seed.seedKey === "welcome-to-inkade",
    )!;

    await app.kernel.proseTree.updateDocument(
      PRINCIPAL.workspaceId,
      welcome.documentId,
      { contentMarkdown: "User changed the body after preflight" },
      { actorType: "human" },
    );

    let rejected = false;
    try {
      await service.purgePristineSeeds(PRINCIPAL, {
        documentIds: preflight.pristineSeedDocuments.map((seed) => seed.documentId),
      });
    } catch {
      rejected = true;
    }
    expect(rejected).toBe(true);
    const survivor = await app.kernel.proseTree.getDocumentById(
      PRINCIPAL.workspaceId,
      welcome.documentId,
    );
    expect(survivor?.contentMarkdown).toBe("User changed the body after preflight");
    expect(
      (await app.kernel.proseTree.listDocuments(PRINCIPAL.workspaceId, { limit: null })).length,
    ).toBe(2);
  });

  test("preflight detects completed/trashed tasks, archived projects, trashed documents, and custom objects", async () => {
    process.env.INKADE_SKIP_SEED = "true";

    const completedTaskApp = startApp();
    await completedTaskApp.ready;
    const task = await completedTaskApp.services.task.createTask(PRINCIPAL, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Completed task",
      parseQuickSyntax: false,
    });
    await completedTaskApp.services.task.completeTask(PRINCIPAL, task.id, true);
    const completedTaskPreflight = await new MigrationTargetService(
      completedTaskApp.kernel,
    ).preflight(PRINCIPAL);
    expect(completedTaskPreflight.state).toBe("has_user_content");
    expect(completedTaskPreflight.userTaskCount).toBe(1);

    const archivedProjectApp = startApp();
    await archivedProjectApp.ready;
    const project = await archivedProjectApp.services.project.createProject(PRINCIPAL, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Archived project",
    });
    await archivedProjectApp.services.project.archiveProject(PRINCIPAL, project.id);
    const archivedProjectPreflight = await new MigrationTargetService(
      archivedProjectApp.kernel,
    ).preflight(PRINCIPAL);
    expect(archivedProjectPreflight.state).toBe("has_user_content");
    expect(archivedProjectPreflight.userProjectCount).toBe(1);

    const trashedDocApp = startApp();
    await trashedDocApp.ready;
    const doc = await trashedDocApp.services.document.createDocument(PRINCIPAL, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Trashed doc",
      contentMarkdown: "body",
    });
    await trashedDocApp.kernel.proseTree.trashDocument(PRINCIPAL.workspaceId, doc.id);
    const trashedDocPreflight = await new MigrationTargetService(
      trashedDocApp.kernel,
    ).preflight(PRINCIPAL);
    expect(trashedDocPreflight.state).toBe("has_user_content");
    expect(trashedDocPreflight.userDocumentCount).toBe(1);

    const customObjectApp = startApp();
    await customObjectApp.ready;
    await customObjectApp.kernel.object.createObjectType(PRINCIPAL.workspaceId, {
      typeId: "custom:migration_item",
      name: "Migration Item",
      pluralName: "Migration Items",
      capabilities: [],
    });
    await customObjectApp.kernel.object.createObject(PRINCIPAL.workspaceId, {
      typeId: "custom:migration_item",
      title: "Custom object",
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    const customObjectPreflight = await new MigrationTargetService(
      customObjectApp.kernel,
    ).preflight(PRINCIPAL);
    expect(customObjectPreflight.state).toBe("has_user_content");
  });
});
