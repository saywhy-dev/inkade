/* eslint-disable boundaries/dependencies -- P1-17 dual-real-service integration test must drive both the server app and the desktop migration engine. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SYNC_ENTITY_TYPES,
  type OpenEntityType,
  type SyncEntityType,
} from "@inkade/core";
import {
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
} from "../../../../packages/db/src/seed.ts";
import {
  createInkadeClient,
  type InkadeClient,
} from "../../../../packages/sdk/src/client.ts";
import { createInkadeApp, type InkadeAppInstance } from "../../../server/src/app.ts";
import { InMemoryMigrationCheckpointStore } from "./checkpoint.ts";
import { migrateLocalToRemote } from "../migration-engine.ts";
import {
  LocalToRemoteMigrationError,
  type MigrationClientLike,
} from "./types.ts";

const TEMP_DIRS: string[] = [];
const APPS: InkadeAppInstance[] = [];

afterEach(() => {
  while (APPS.length > 0) APPS.pop()?.close();
  while (TEMP_DIRS.length > 0) rmSync(TEMP_DIRS.pop()!, { recursive: true, force: true });
});

function startApp(seedMode: "full" | "structure_only" = "full"): { app: InkadeAppInstance; client: InkadeClient } {
  const dir = mkdtempSync(join(tmpdir(), "inkade-p1-17-mig-"));
  TEMP_DIRS.push(dir);
  const app = createInkadeApp({
    dbPath: join(dir, "inkade.db"),
    dataDir: dir,
    localAutoAuth: true,
    seedMode,
  });
  APPS.push(app);
  const client = createInkadeClient({
    baseUrl: "http://inkade.test",
    fetch: (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const req = input instanceof Request ? input : new Request(input, init);
      return Promise.resolve(app.fetch(req));
    },
  });
  return { app, client };
}

const BUILTIN_SYNC_TYPE_SET: ReadonlySet<string> = new Set(SYNC_ENTITY_TYPES.values);

function isBuiltInSyncType(entityType: OpenEntityType): entityType is SyncEntityType {
  return BUILTIN_SYNC_TYPE_SET.has(entityType);
}

function toMigrationClient(
  client: InkadeClient,
  options: { readonly failTaskPushAfter?: number } = {},
): MigrationClientLike {
  let taskPushes = 0;
  return {
    sync: {
      pull: (input) => client.sync.pull(input),
      push: (input) => {
        if (
          input.mutations.some(
            (m) => m.op.op === "object.upsert" && m.op.entityType === "task",
          )
        ) {
          taskPushes += 1;
        }
        if (options.failTaskPushAfter !== undefined && taskPushes > options.failTaskPushAfter) {
          return Promise.reject(new Error("injected migration push failure"));
        }
        return client.sync.push(input);
      },
      uploadBlobChunk: (sha256, index, total, bytes) =>
        client.sync.uploadBlobChunk(sha256, index, total, bytes),
      getOversizeEntity: (entityType, entityId) => {
        if (!isBuiltInSyncType(entityType)) {
          return Promise.reject(
            new Error(`Unsupported oversize entityType in SDK wrapper: ${entityType}`),
          );
        }
        return client.sync.getOversizeEntity(entityType, entityId);
      },
    },
    attachments: {
      download: (id) => client.attachments.download(id),
      upload: (input) => client.attachments.upload(input),
    },
    auth: { whoami: () => client.auth.whoami() },
    ...(client.migration
      ? {
          migration: {
            preflight: () => client.migration.preflight(),
            purgePristineSeeds: (input) => client.migration.purgePristineSeeds(input),
          },
        }
      : {}),
  };
}

async function readPreflight(client: MigrationClientLike) {
  if (!client.migration) throw new Error("migration API missing from test client");
  return client.migration.preflight();
}

async function seedSourceContent(app: InkadeAppInstance): Promise<void> {
  const doc = await app.kernel.proseTree.createDocument(
    DEFAULT_WORKSPACE_ID,
    {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "P1-17 source brief",
      contentMarkdown: "Local content that must survive the migration.",
      tags: ["p1-17", "source"],
    },
    { actorType: "human" },
  );
  for (let i = 0; i < 3; i += 1) {
    await app.kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: `P1-17 task ${String(i)}`,
    });
  }
  expect(doc.title).toBe("P1-17 source brief");
}

async function targetDocumentCount(app: InkadeAppInstance): Promise<number> {
  return (await app.kernel.proseTree.listDocuments(DEFAULT_WORKSPACE_ID, { limit: null })).length;
}

async function targetTaskCount(app: InkadeAppInstance): Promise<number> {
  const result = await app.kernel.work.listTasks(DEFAULT_WORKSPACE_ID, { limit: 1 });
  return result.total;
}

describe("P1-17 unseeded targets and fingerprint-verified pristine seed preflight", () => {
  test("1. explicitly unseeded target: blank_remote succeeds and strict P1-08 reconciliation passes", async () => {
    const source = startApp("full");
    const target = startApp("structure_only");
    await Promise.all([source.app.ready, target.app.ready]);
    await seedSourceContent(source.app);
    expect(await targetDocumentCount(target.app)).toBe(0);

    const result = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: toMigrationClient(source.client),
      remoteClient: toMigrationClient(target.client),
    });

    expect(result.reconciliation.verified).toBe(true);
    expect(await targetDocumentCount(target.app)).toBeGreaterThanOrEqual(1);
    expect(await targetTaskCount(target.app)).toBe(3);
  });

  test("2. default seeded target: preflight classifies pristine seeds, explicit purge then blank_remote passes reconciliation", async () => {
    const source = startApp("full");
    const target = startApp("full");
    await Promise.all([source.app.ready, target.app.ready]);
    await seedSourceContent(source.app);

    // Without an explicit policy the migration must refuse to touch a seeded target.
    let blocked: LocalToRemoteMigrationError | null = null;
    try {
      await migrateLocalToRemote({
        mode: "blank_remote",
        localClient: toMigrationClient(source.client),
        remoteClient: toMigrationClient(target.client),
      });
    } catch (error) {
      if (error instanceof LocalToRemoteMigrationError) blocked = error;
    }
    expect(blocked?.code).toBe("REMOTE_WORKSPACE_PRISTINE_SEEDS");
    expect(await targetDocumentCount(target.app)).toBe(2);

    const preflight = await readPreflight(toMigrationClient(target.client));
    expect(preflight.state).toBe("pristine_seeded_only");
    expect(preflight.pristineSeedDocuments.length).toBe(2);
    expect(preflight.pristineSeedDocuments.some((seed) => seed.seedKey === "welcome-to-inkade")).toBe(true);

    const result = await migrateLocalToRemote({
      mode: "blank_remote",
      blankRemoteSeedPolicy: "clear_pristine_seeds",
      localClient: toMigrationClient(source.client),
      remoteClient: toMigrationClient(target.client),
    });

    expect(result.reconciliation.verified).toBe(true);
    const docs = await target.app.kernel.proseTree.listDocuments(DEFAULT_WORKSPACE_ID, { limit: null });
    expect(docs.some((doc) => doc.title === "P1-17 source brief")).toBe(true);
    expect(await targetTaskCount(target.app)).toBe(3);
  });

  test("3. edited seed is user content: blank_remote is blocked with zero writes and the edited seed stays intact", async () => {
    const source = startApp("full");
    const target = startApp("full");
    await Promise.all([source.app.ready, target.app.ready]);
    await seedSourceContent(source.app);
    const welcome = await target.app.kernel.proseTree.getDocumentBySlug(
      DEFAULT_WORKSPACE_ID,
      "welcome-to-inkade",
    );
    expect(welcome).not.toBeNull();
    await target.app.kernel.proseTree.updateDocument(
      DEFAULT_WORKSPACE_ID,
      welcome!.id,
      { title: "Welcome · user edited", contentMarkdown: "My own notes" },
      { actorType: "human" },
    );

    const preflight = await readPreflight(toMigrationClient(target.client));
    expect(preflight.state).toBe("has_user_content");

    const docsBefore = await target.app.kernel.proseTree.listDocuments(DEFAULT_WORKSPACE_ID, { limit: null });
    let blocked: LocalToRemoteMigrationError | null = null;
    try {
      await migrateLocalToRemote({
        mode: "blank_remote",
        blankRemoteSeedPolicy: "clear_pristine_seeds",
        localClient: toMigrationClient(source.client),
        remoteClient: toMigrationClient(target.client),
      });
    } catch (error) {
      if (error instanceof LocalToRemoteMigrationError) blocked = error;
    }
    expect(blocked?.code).toBe("REMOTE_WORKSPACE_NOT_EMPTY");

    const docsAfter = await target.app.kernel.proseTree.listDocuments(DEFAULT_WORKSPACE_ID, { limit: null });
    expect(docsAfter.length).toBe(docsBefore.length);
    const edited = docsAfter.find((doc) => doc.id === welcome!.id);
    expect(edited?.title).toBe("Welcome · user edited");
    expect(edited?.contentMarkdown).toBe("My own notes");
    expect(await targetTaskCount(target.app)).toBe(0);
  });

  test("4. same-title user document in an unseeded target is protected, never treated as a seed", async () => {
    const source = startApp("full");
    const target = startApp("structure_only");
    await Promise.all([source.app.ready, target.app.ready]);
    await seedSourceContent(source.app);
    const userDoc = await target.app.kernel.proseTree.createDocument(
      DEFAULT_WORKSPACE_ID,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Welcome to Inkade",
        slug: "welcome-to-inkade",
        contentMarkdown: "Hand written by the user, not a seed.",
      },
      { actorType: "human" },
    );

    const preflight = await readPreflight(toMigrationClient(target.client));
    expect(preflight.state).toBe("has_user_content");
    expect(preflight.pristineSeedDocuments.length).toBe(0);

    let blocked: LocalToRemoteMigrationError | null = null;
    try {
      await migrateLocalToRemote({
        mode: "blank_remote",
        blankRemoteSeedPolicy: "clear_pristine_seeds",
        localClient: toMigrationClient(source.client),
        remoteClient: toMigrationClient(target.client),
      });
    } catch (error) {
      if (error instanceof LocalToRemoteMigrationError) blocked = error;
    }
    expect(blocked?.code).toBe("REMOTE_WORKSPACE_NOT_EMPTY");

    const survivor = await target.app.kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, userDoc.id);
    expect(survivor?.contentMarkdown).toBe("Hand written by the user, not a seed.");
    expect(await targetTaskCount(target.app)).toBe(0);
  });

  test("6. a blocked blank_remote preflight is re-evaluated on resume and never bypasses new user content", async () => {
    const source = startApp("full");
    const target = startApp("full");
    await Promise.all([source.app.ready, target.app.ready]);
    await seedSourceContent(source.app);

    const store = new InMemoryMigrationCheckpointStore();
    const checkpointKey = "p1-17-resume-after-block";
    let blocked: LocalToRemoteMigrationError | null = null;
    try {
      await migrateLocalToRemote({
        mode: "blank_remote",
        localClient: toMigrationClient(source.client),
        remoteClient: toMigrationClient(target.client),
        checkpointStore: store,
        checkpointKey,
      });
    } catch (error) {
      if (error instanceof LocalToRemoteMigrationError) blocked = error;
    }
    expect(blocked?.code).toBe("REMOTE_WORKSPACE_PRISTINE_SEEDS");
    expect((await store.load(checkpointKey))?.blankTargetVerified).not.toBe(true);

    const userDoc = await target.app.kernel.proseTree.createDocument(
      DEFAULT_WORKSPACE_ID,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "User content after preflight",
        contentMarkdown: "must survive",
      },
      { actorType: "human" },
    );

    let resumedBlocked: LocalToRemoteMigrationError | null = null;
    try {
      await migrateLocalToRemote({
        mode: "blank_remote",
        blankRemoteSeedPolicy: "clear_pristine_seeds",
        localClient: toMigrationClient(source.client),
        remoteClient: toMigrationClient(target.client),
        checkpointStore: store,
        checkpointKey,
      });
    } catch (error) {
      if (error instanceof LocalToRemoteMigrationError) resumedBlocked = error;
    }
    expect(resumedBlocked?.code).toBe("REMOTE_WORKSPACE_NOT_EMPTY");
    const survivor = await target.app.kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, userDoc.id);
    expect(survivor?.contentMarkdown).toBe("must survive");
    expect(await targetTaskCount(target.app)).toBe(0);
  });

  test("5. interrupted blank_remote with explicit seed purge resumes without duplicates and reconciles strictly", async () => {
    const source = startApp("full");
    const target = startApp("full");
    await Promise.all([source.app.ready, target.app.ready]);
    await seedSourceContent(source.app);
    const seedWelcome = await target.app.kernel.proseTree.getDocumentBySlug(
      DEFAULT_WORKSPACE_ID,
      "welcome-to-inkade",
    );
    expect(seedWelcome).not.toBeNull();

    const store = new InMemoryMigrationCheckpointStore();
    const checkpointKey = "p1-17-resume-run";
    let caught: LocalToRemoteMigrationError | null = null;
    try {
      await migrateLocalToRemote({
        mode: "blank_remote",
        blankRemoteSeedPolicy: "clear_pristine_seeds",
        localClient: toMigrationClient(source.client),
        remoteClient: toMigrationClient(target.client, { failTaskPushAfter: 0 }),
        checkpointStore: store,
        checkpointKey,
      });
    } catch (error) {
      if (error instanceof LocalToRemoteMigrationError) caught = error;
    }
    expect(caught).not.toBeNull();
    expect(await store.load(checkpointKey)).not.toBeNull();
    const docsAfterFailure = await targetDocumentCount(target.app);
    expect(docsAfterFailure).toBeGreaterThanOrEqual(1);

    const resumed = await migrateLocalToRemote({
      mode: "blank_remote",
      blankRemoteSeedPolicy: "clear_pristine_seeds",
      localClient: toMigrationClient(source.client),
      remoteClient: toMigrationClient(target.client),
      checkpointStore: store,
      checkpointKey,
    });
    expect(resumed.reconciliation.verified).toBe(true);
    expect(await targetTaskCount(target.app)).toBe(3);
    const docs = await target.app.kernel.proseTree.listDocuments(DEFAULT_WORKSPACE_ID, { limit: null });
    expect(docs.filter((doc) => doc.title === "P1-17 source brief").length).toBe(1);
    expect(docs.some((doc) => doc.id === seedWelcome!.id)).toBe(false);
  });

  test("7. blank_remote migration preserves exact wikilink entity_links without duplicating server-derived links", async () => {
    const source = startApp("full");
    const target = startApp("structure_only");
    await Promise.all([source.app.ready, target.app.ready]);
    await source.app.kernel.proseTree.createDocument(
      DEFAULT_WORKSPACE_ID,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Wikilink Source Article",
        contentMarkdown: "Links to [[Daily · Today]] and [[Unresolved Target Alpha]] twice: [[Unresolved Target Alpha]].",
      },
      { actorType: "human" },
    );

    const sourceLinks = await source.app.kernel.object.listLinks(DEFAULT_WORKSPACE_ID, {});
    expect(sourceLinks.length).toBeGreaterThanOrEqual(3);

    const report = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: toMigrationClient(source.client),
      remoteClient: toMigrationClient(target.client),
    });
    expect(report.reconciliation.verified).toBe(true);
    expect(report.reconciliation.byEntityType.entity_link.matched).toBe(true);

    const targetLinks = await target.app.kernel.object.listLinks(DEFAULT_WORKSPACE_ID, {});
    expect(targetLinks.map((l) => l.id).sort()).toEqual(sourceLinks.map((l) => l.id).sort());
    expect(targetLinks.length).toBe(sourceLinks.length);
  });

  test("8. C-P1-40: edited wikilink context preserves old lnk_w_* ID and converges 1:1 without duplicate links", async () => {
    const source = startApp("full");
    const target = startApp("structure_only");
    await Promise.all([source.app.ready, target.app.ready]);
    await source.app.kernel.proseTree.createDocument(
      DEFAULT_WORKSPACE_ID,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Wikilink Target",
        contentMarkdown: "Target body",
      },
      { actorType: "human" },
    );
    const srcDoc = await source.app.kernel.proseTree.createDocument(
      DEFAULT_WORKSPACE_ID,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Wikilink Source",
        contentMarkdown: "Initial context [[Wikilink Target]]",
      },
      { actorType: "human" },
    );
    const linksBeforeEdit = await source.app.kernel.object.listLinks(DEFAULT_WORKSPACE_ID, {
      srcType: "document",
      srcId: srcDoc.id,
    });
    expect(linksBeforeEdit).toHaveLength(1);
    const oldLinkId = linksBeforeEdit[0]!.id;

    // Edit surrounding text so links.ts Pass 2 keeps `oldLinkId` while changing anchor contextSnippet.
    await source.app.kernel.proseTree.updateDocument(
      DEFAULT_WORKSPACE_ID,
      srcDoc.id,
      { contentMarkdown: "Edited surrounding context [[Wikilink Target]]" },
      { actorType: "human" },
    );
    const sourceLinks = await source.app.kernel.object.listLinks(DEFAULT_WORKSPACE_ID, {
      srcType: "document",
      srcId: srcDoc.id,
    });
    expect(sourceLinks).toHaveLength(1);
    expect(sourceLinks[0]!.id).toBe(oldLinkId);

    const report = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: toMigrationClient(source.client),
      remoteClient: toMigrationClient(target.client),
    });
    expect(report.reconciliation.verified).toBe(true);
    expect(report.reconciliation.byEntityType.entity_link.matched).toBe(true);

    const targetLinks = await target.app.kernel.object.listLinks(DEFAULT_WORKSPACE_ID, {
      srcType: "document",
      srcId: srcDoc.id,
    });
    expect(targetLinks.map((l) => l.id)).toEqual([oldLinkId]);
  });
});
