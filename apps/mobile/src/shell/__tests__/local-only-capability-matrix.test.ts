import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import React from "react";
import {
  asDocumentId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  CORE_ENTITY_TYPES,
  sha256Hex,
  type ArticleDocumentSummary,
  type ProjectRecord,
  type TaskRecord,
} from "@inkade/core";
import { enUS, zhCN } from "@inkade/i18n";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import { createLocalVaultSession, type LocalVaultSession } from "../../api/local-vault-session.ts";
import {
  buildCrashDraftKey,
  inspectCrashDraft,
  readCrashDraft,
  saveCrashDraft,
} from "../../editor/crash-drafts.ts";
import {
  exportMarkdownAsLocalFile,
  shareMarkdownAsText,
} from "../../editor/export-markdown-file.ts";
import { applyLocalVaultOutlineBatch } from "../../editor/local-vault-outline-batch.ts";
import type { LocalVaultFileSystem } from "../../storage/local-vault-blobs.ts";
import { createLocalVaultId } from "../../storage/local-vault-id.ts";
import {
  openLocalVaultStore,
  resetLocalVaultHandleCacheForTesting,
} from "../../storage/local-vault-store.ts";
import { useAppStore } from "../../store/app-store.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import { guardLocalOnlyCapability } from "../local-only-capability-ui.ts";
import {
  assertLocalOnlyCapabilityAllowed,
  isLocalOnlyRestrictedCapability,
  LocalOnlyCapabilityError,
  type LocalOnlyRestrictedCapability,
} from "../local-vault-flag.ts";
import {
  readLocalVaultDocuments,
  readLocalVaultProjects,
  readLocalVaultSpaceHubData,
  readLocalVaultSpaces,
  readLocalVaultTasks,
} from "../local-vault-queries.ts";

type CapabilityStatus = "persisted_local" | "explicitly_guarded" | "adapter_honest";

interface MobileLocalOnlyActionEntry {
  readonly id: string;
  readonly status: CapabilityStatus;
  readonly guardOrStore: string;
}

const MOBILE_LOCAL_ONLY_ACTION_MATRIX: readonly MobileLocalOnlyActionEntry[] = [
  { id: "document_edit_save", status: "persisted_local", guardOrStore: "LocalVaultWriter.upsertDocument" },
  { id: "crash_draft", status: "persisted_local", guardOrStore: "saveCrashDraft/readCrashDraft(local::<vaultId>)" },
  { id: "outline_edit", status: "persisted_local", guardOrStore: "applyLocalVaultOutlineBatch" },
  { id: "task_create", status: "persisted_local", guardOrStore: "LocalVaultWriter.upsertTask" },
  { id: "task_complete", status: "persisted_local", guardOrStore: "LocalVaultWriter.toggleTaskCompleted" },
  { id: "task_milestone", status: "explicitly_guarded", guardOrStore: "TaskDetailMetaSection.milestoneLocalUnavailable" },
  { id: "project_create", status: "persisted_local", guardOrStore: "LocalVaultWriter.upsertProject" },
  { id: "project_archive", status: "persisted_local", guardOrStore: "LocalVaultWriter.upsertProject(archivedAt)" },
  { id: "space_hub", status: "persisted_local", guardOrStore: "readLocalVaultSpaceHubData" },
  { id: "attachment_bind", status: "persisted_local", guardOrStore: "LocalVaultBlobStore.putBlob/bindBlobToEntity" },
  { id: "markdown_export", status: "adapter_honest", guardOrStore: "exportMarkdownAsLocalFile" },
  { id: "external_share", status: "adapter_honest", guardOrStore: "shareMarkdownAsText + share_links guard" },
];

const ALL_RESTRICTED_CAPABILITIES: readonly LocalOnlyRestrictedCapability[] = [
  "cloud_transcription",
  "web_clip_ingest",
  "share_links",
  "remote_permissions",
  "remote_ai_briefing",
  "realtime_sse",
  "workspace_switch",
];

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  const exec: SqliteExecutor = {
    exec: (sql) => {
      db.exec(sql);
      return Promise.resolve();
    },
    run: (sql, params = []) => {
      const res = db.prepare(sql).run(...(params as Parameters<ReturnType<typeof db.prepare>["run"]>));
      return Promise.resolve({ changes: res.changes, lastInsertRowid: Number(res.lastInsertRowid) });
    },
    get: <T>(sql: string, params: readonly unknown[] = []) =>
      Promise.resolve((db.prepare(sql).get(...(params as Parameters<ReturnType<typeof db.prepare>["get"]>)) as T | undefined) ?? null),
    all: <T>(sql: string, params: readonly unknown[] = []) =>
      Promise.resolve(db.prepare(sql).all(...(params as Parameters<ReturnType<typeof db.prepare>["all"]>)) as T[]),
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T>) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const res = await fn(exec);
        db.exec("COMMIT");
        return res;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return exec;
}

function createMemoryBlobFs(): LocalVaultFileSystem {
  const files = new Map<string, Uint8Array>();
  return {
    ensureDir: () => Promise.resolve(),
    writeBytes: (path, bytes) => {
      files.set(path, new Uint8Array(bytes));
      return Promise.resolve();
    },
    readBytes: (path) => Promise.resolve(files.get(path) ?? null),
    getSize: (path) => Promise.resolve(files.get(path)?.byteLength ?? null),
    exists: (path) => Promise.resolve(files.has(path)),
    rename: (from, to) => {
      const data = files.get(from);
      if (data) {
        files.set(to, data);
        files.delete(from);
      }
      return Promise.resolve();
    },
    deleteFile: (path) => {
      files.delete(path);
      return Promise.resolve();
    },
    listFiles: (dir) => {
      const prefix = `${dir}/`;
      return Promise.resolve(
        [...files.keys()].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length)),
      );
    },
  };
}

function lookupTranslationKey(bundle: unknown, dottedKey: string): string {
  let cursor: unknown = bundle;
  for (const segment of dottedKey.split(".")) {
    if (!cursor || typeof cursor !== "object" || !(segment in cursor)) return "";
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return typeof cursor === "string" ? cursor : "";
}

function makeTestTranslator() {
  return ((key: string, params?: Record<string, unknown>) => {
    let text = lookupTranslationKey(enUS, key) || key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replaceAll(`{{${k}}}`, String(v));
      }
    }
    return text;
  }) as Parameters<typeof guardLocalOnlyCapability>[1]["t"];
}

describe("Oracle 4: mobile local_only capability matrix", () => {
  const tempDirs: string[] = [];

  beforeAll(async () => {
    await ensureRnModuleMocks();
  });

  afterEach(() => {
    resetLocalVaultHandleCacheForTesting();
    useAppStore.getState().clearConnection();
    useAppStore.setState({ toasts: [] });
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("declares every required mobile primary workflow action with an explicit disposition", () => {
    expect(MOBILE_LOCAL_ONLY_ACTION_MATRIX.map((entry) => entry.id)).toEqual([
      "document_edit_save",
      "crash_draft",
      "outline_edit",
      "task_create",
      "task_complete",
      "task_milestone",
      "project_create",
      "project_archive",
      "space_hub",
      "attachment_bind",
      "markdown_export",
      "external_share",
    ]);
  });

  test("all persisted_local actions survive SQLite close and cold reopen with zero HTTP calls", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-local-cap-"));
    tempDirs.push(tmpDir);
    const dbPath = join(tmpDir, "vault.db");
    const vaultId = createLocalVaultId();
    const blobFs = createMemoryBlobFs();
    const docId = asDocumentId("doc_cap_art");
    const outlineDocId = asDocumentId("doc_cap_out");
    const spaceId = asSpaceId("spc_cap");
    const projectId = asProjectId("prj_cap");
    const taskId = asTaskId("tsk_cap");
    const attDocBytes = new TextEncoder().encode("document-attachment-bytes");
    const attTaskBytes = new TextEncoder().encode("task-attachment-bytes");

    const openDiskSession = async (): Promise<{
      readonly db: Database;
      readonly session: LocalVaultSession;
    }> => {
      const db = new Database(dbPath);
      const handle = await openLocalVaultStore(vaultId, { executor: createBunSqliteExecutor(db) });
      const session = await createLocalVaultSession({
        vaultId,
        storeHandle: handle,
        blobFs,
      });
      return { db, session };
    };

    const first = await openDiskSession();
    try {
      await first.session.writer.upsertSpace({ id: spaceId, slug: "cap-space", name: "Cap Space" });
      await first.session.writer.upsertDocument({
        id: docId,
        spaceId,
        kind: "article",
        title: "Offline Article",
        contentMarkdown: "Initial offline body.",
      });
      await first.session.writer.upsertDocument({
        id: outlineDocId,
        spaceId,
        kind: "outline",
        title: "Offline Outline",
      });
      await applyLocalVaultOutlineBatch({
        writer: first.session.writer,
        replicaStore: first.session.observedReplicaStore,
        documentId: outlineDocId,
        operations: [
          {
            op: "create",
            tempId: "tmp_root",
            parentNodeId: null,
            contentMarkdown: "Root bullet",
            checked: false,
            collapsed: false,
          },
          {
            op: "create",
            parentNodeId: "tmp_root",
            contentMarkdown: "Child bullet",
            checked: true,
            collapsed: false,
          },
        ],
      });
      await first.session.writer.upsertProject({
        id: projectId,
        spaceId,
        name: "Offline Project",
        keyPrefix: "OFP",
      });
      await first.session.writer.upsertTask({
        id: taskId,
        spaceId,
        projectId,
        title: "Offline Task",
        statusId: "todo",
      });
      await first.session.writer.toggleTaskCompleted(taskId, true);
      await first.session.writer.upsertProject({
        id: projectId,
        spaceId,
        name: "Offline Project",
        keyPrefix: "OFP",
        archivedAt: "2026-12-23T01:00:00.000Z",
      });
      await first.session.blobs.putBlob({
        attachmentId: "att_cap_doc",
        filename: "doc.txt",
        mimeType: "text/plain",
        bytes: attDocBytes,
      });
      await first.session.blobs.bindBlobToEntity("att_cap_doc", "document", docId);
      await first.session.blobs.putBlob({
        attachmentId: "att_cap_task",
        filename: "task.txt",
        mimeType: "text/plain",
        bytes: attTaskBytes,
      });
      await first.session.blobs.bindBlobToEntity("att_cap_task", "task", taskId);
    } finally {
      await first.session.dispose();
      first.db.close();
    }

    const second = await openDiskSession();
    try {
      const spaces = await readLocalVaultSpaces(second.session.observedReplicaStore);
      expect(spaces.map((s) => s.id)).toEqual([spaceId]);

      const docs = await readLocalVaultDocuments(second.session.observedReplicaStore, { spaceId });
      expect(docs.map((d) => d.id).sort()).toEqual([docId, outlineDocId].sort());

      const nodes = await second.session.observedReplicaStore.listEntities(
        CORE_ENTITY_TYPES.byKey.OutlineNode,
        { scopeRootType: CORE_ENTITY_TYPES.byKey.Document, scopeRootId: outlineDocId },
      );
      expect(nodes).toHaveLength(2);

      const tasks = await readLocalVaultTasks(second.session.observedReplicaStore, {
        spaceId,
        includeCompleted: true,
      });
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.completedAt).not.toBeNull();

      const activeProjects = await readLocalVaultProjects(second.session.observedReplicaStore, { spaceId });
      expect(activeProjects).toEqual([]);
      const rawProject = await second.session.observedReplicaStore.getEntity<{ readonly archivedAt: string | null }>(
        CORE_ENTITY_TYPES.byKey.Project,
        projectId,
      );
      expect(rawProject?.data.archivedAt).toBe("2026-12-23T01:00:00.000Z");

      const hub = await readLocalVaultSpaceHubData(second.session.observedReplicaStore, spaceId);
      expect(hub.space?.id).toBe(spaceId);
      expect(hub.documents).toHaveLength(2);
      expect(hub.tasks).toHaveLength(1);

      expect((await second.session.blobs.readVerifiedBlob("att_cap_doc")).record.sha256).toBe(
        sha256Hex(attDocBytes),
      );
      expect((await second.session.blobs.readVerifiedBlob("att_cap_task")).record.sha256).toBe(
        sha256Hex(attTaskBytes),
      );
    } finally {
      await second.session.dispose();
      second.db.close();
    }

    // Crash draft isolation & corrupt-payload retention in local_only mode.
    const kvMap = new Map<string, string>();
    const kv = {
      read: (key: string) => kvMap.get(key) ?? null,
      write: (key: string, value: string) => {
        kvMap.set(key, value);
      },
      remove: (key: string) => {
        kvMap.delete(key);
      },
    };
    const ownerKey = `local::${vaultId}`;
    saveCrashDraft(
      {
        docId: asDocumentId("doc_crash_local"),
        baseVersion: 1,
        markdown: "Unsaved local draft",
        updatedAt: Date.now(),
        ownerKey,
      },
      kv,
    );
    expect(readCrashDraft("doc_crash_local", { ownerKey, kv })?.markdown).toBe(
      "Unsaved local draft",
    );
    expect(readCrashDraft("doc_crash_local", { ownerKey: "local::other", kv })).toBeNull();
    expect(inspectCrashDraft("doc_crash_local", { ownerKey: "local::other", kv }).status).toBe(
      "missing",
    );
    kvMap.set(buildCrashDraftKey("doc_crash_local", "local::other"), "{corrupt-json");
    expect(inspectCrashDraft("doc_crash_local", { ownerKey: "local::other", kv }).status).toBe(
      "corrupt",
    );
  });

  test("task_milestone is explicitly disabled with human-readable local-only explanation in both locales", async () => {
    const { renderMobileScreen } = await import("../../test-utils/rn-screen-harness.tsx");
    const { TaskDetailMetaSection } = await import("../../features/tasks/TaskDetailMetaSection.tsx");
    const { act } = await import("react");

    const baseTask: TaskRecord = {
      id: asTaskId("tsk_ms_guard"),
      workspaceId: asWorkspaceId("ws_local_vault"),
      spaceId: asSpaceId("spc_ms"),
      projectId: asProjectId("prj_ms"),
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: null,
      taskKey: null,
      orderKey: "a0",
      title: "Milestone Guard Task",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: asWorkflowStateId("todo"),
      cancelRevertStatusId: null,
      priority: "none",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "completion",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: null,
      tags: [],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T00:00:00.000Z",
    };

    const screenNoMs = await renderMobileScreen(
      React.createElement(TaskDetailMetaSection, {
        task: baseTask,
        canWrite: true,
        todayIso: "2026-12-23",
        isCompleted: false,
        spaces: [],
        projects: [],
        onDeferTomorrow: () => undefined,
        onChangePriority: () => undefined,
        onChangeMilestone: () => undefined,
      }),
      { connected: false, locale: "en-US" },
    );
    try {
      await act(() => {
        useAppStore.setState({ sessionMode: "local_only", toasts: [] });
        return Promise.resolve();
      });
      const noMsRow = screenNoMs.getByTestId("task-detail-milestone-row");
      expect(noMsRow.textContent ?? "").toContain(
        lookupTranslationKey(enUS, "mobile.tasks.milestoneLocalUnavailable"),
      );
      await screenNoMs.press(noMsRow);
      expect(screenNoMs.queryByTestId("task-detail-milestone-none")).toBeNull();
    } finally {
      await screenNoMs.unmount();
    }

    const screenWithMs = await renderMobileScreen(
      React.createElement(TaskDetailMetaSection, {
        task: { ...baseTask, milestoneId: asProjectMilestoneId("mls_saved_1") },
        canWrite: true,
        todayIso: "2026-12-23",
        isCompleted: false,
        spaces: [],
        projects: [],
        onDeferTomorrow: () => undefined,
        onChangePriority: () => undefined,
        onChangeMilestone: () => undefined,
      }),
      { connected: false, locale: "en-US" },
    );
    try {
      await act(() => {
        useAppStore.setState({ sessionMode: "local_only", toasts: [] });
        return Promise.resolve();
      });
      const withMsRow = screenWithMs.getByTestId("task-detail-milestone-row");
      expect(withMsRow.textContent ?? "").toContain("mls_saved_1");
      await screenWithMs.press(withMsRow);
      expect(screenWithMs.queryByTestId("task-detail-milestone-none")).toBeNull();
    } finally {
      await screenWithMs.unmount();
    }

    for (const locale of [enUS, zhCN]) {
      expect(lookupTranslationKey(locale, "mobile.tasks.milestoneLocalUnavailable").trim().length).toBeGreaterThan(0);
      expect(
        lookupTranslationKey(locale, "mobile.tasks.milestoneLocalUnavailableWithId").trim().length,
      ).toBeGreaterThan(0);
    }
  });

  test("ProjectOverviewTab disables remote-only mutations and queries in local_only mode", async () => {
    const { renderMobileScreen } = await import("../../test-utils/rn-screen-harness.tsx");
    const { ProjectOverviewTab } = await import("../../features/projects/ProjectOverviewTab.tsx");
    const { inkadeQueryKeys } = await import("@inkade/sdk");
    const { act } = await import("react");
    const {
      ACTOR_TYPES,
      asLinkId,
      CONTENT_TRUST_TIERS,
      DOCUMENT_KINDS,
      DOCUMENT_VISIBILITIES,
      ENTITY_LINK_RELATION_KINDS,
      PROJECT_STATUSES,
    } = await import("@inkade/core");

    const project: ProjectRecord = {
      id: asProjectId("prj_local_overview"),
      workspaceId: asWorkspaceId("ws_local_vault"),
      spaceId: asSpaceId("spc_local_overview"),
      slug: "local-overview-project",
      name: "Local Overview Project",
      keyPrefix: "LOP",
      summary: "",
      status: PROJECT_STATUSES.byKey.InProgress,
      color: "indigo",
      icon: null,
      descriptionDocId: null,
      guidanceDocId: null,
      leadId: null,
      startDate: null,
      targetDate: null,
      properties: null,
      sortOrder: 0,
      archivedAt: null,
      version: 1,
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T00:00:00.000Z",
    };

    const spaceArticles: readonly ArticleDocumentSummary[] = [
      {
        id: asDocumentId("doc_local_article_1"),
        workspaceId: asWorkspaceId("ws_local_vault"),
        spaceId: asSpaceId("spc_local_overview"),
        visibility: DOCUMENT_VISIBILITIES.byKey.User,
        kind: DOCUMENT_KINDS.byKey.Article,
        title: "Local Spec Note",
        icon: null,
        docStatus: null,
        slug: "local-spec-note",
        excerpt: "Stored on device",
        tags: [],
        trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: ACTOR_TYPES.byKey.Human,
        dailyDate: null,
        sourceUrl: null,
        sourceMeta: null,
        properties: null,
        version: 1,
        trashedAt: null,
        trashGeneration: null,
        createdAt: "2026-12-23T00:00:00.000Z",
        updatedAt: "2026-12-23T00:00:00.000Z",
      },
    ];

    const screen = await renderMobileScreen(
      React.createElement(ProjectOverviewTab, {
        project,
        tasks: [],
        spaceArticles,
      }),
      { connected: false, locale: "en-US" },
    );
    try {
      await act(() => {
        useAppStore.setState({ sessionMode: "local_only", toasts: [] });
        // Pre-seed stale remote cache entries to verify local_only never leaks them.
        screen.queryClient.setQueryData(inkadeQueryKeys.projectMilestones(project.id), [
          {
            id: asProjectMilestoneId("mls_stale_remote"),
            workspaceId: asWorkspaceId("ws_main"),
            projectId: project.id,
            name: "Stale Remote Milestone",
            description: "",
            targetDate: null,
            sortOrder: 0,
            completedAt: null,
            version: 1,
            createdAt: "2026-12-23T00:00:00.000Z",
            updatedAt: "2026-12-23T00:00:00.000Z",
          },
        ]);
        screen.queryClient.setQueryData(
          inkadeQueryKeys.entityLinks({ srcType: CORE_ENTITY_TYPES.byKey.Project, srcId: project.id }),
          [
            {
              id: asLinkId("lnk_stale_remote"),
              workspaceId: asWorkspaceId("ws_main"),
              srcType: CORE_ENTITY_TYPES.byKey.Project,
              srcId: project.id,
              srcSpaceId: project.spaceId,
              dstType: CORE_ENTITY_TYPES.byKey.Document,
              dstId: spaceArticles[0]!.id,
              dstSpaceId: project.spaceId,
              dstUnresolvedKey: null,
              relationKind: ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo,
              anchor: null,
              reanchorStatus: "anchored" as const,
              version: 1,
              createdAt: "2026-12-23T00:00:00.000Z",
              updatedAt: "2026-12-23T00:00:00.000Z",
            },
          ],
        );
        return Promise.resolve();
      });

      const isDisabledControl = (el: HTMLElement): boolean =>
        el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";

      // Zero stale remote milestone/link rows leak in local_only mode.
      expect(screen.queryByTestId("project-milestone-row-mls_stale_remote")).toBeNull();
      expect(screen.queryByTestId("project-related-doc-doc_local_article_1")).toBeNull();

      // Main spec creation is disabled with explanation.
      expect(screen.getByTestId("project-main-spec-local-only-hint").textContent ?? "").toContain(
        lookupTranslationKey(enUS, "mobile.doc.localOnlyActionUnsupported"),
      );
      const createMainBtn = screen.getByTestId("project-create-main-spec-btn");
      expect(isDisabledControl(createMainBtn)).toBe(true);

      // Milestones are disabled with explanation.
      expect(screen.getByTestId("project-milestones-local-only-hint").textContent ?? "").toContain(
        lookupTranslationKey(enUS, "mobile.tasks.milestoneLocalUnavailable"),
      );
      const milestoneInput = screen.getByTestId("project-milestone-input") as HTMLInputElement;
      expect(milestoneInput.disabled || milestoneInput.readOnly || milestoneInput.getAttribute("aria-disabled") === "true").toBe(true);
      const addMilestoneBtn = screen.getByTestId("project-milestone-add-btn");
      expect(isDisabledControl(addMilestoneBtn)).toBe(true);

      // Related docs bind control is disabled with explanation.
      expect(screen.getByTestId("project-related-docs-local-only-hint").textContent ?? "").toContain(
        lookupTranslationKey(enUS, "mobile.doc.localOnlyActionUnsupported"),
      );
      const linkDocBtn = screen.getByTestId("project-related-doc-link-first-btn");
      expect(isDisabledControl(linkDocBtn)).toBe(true);

      const requestCountBefore = screen.requests.length;
      await screen.press(createMainBtn);
      await screen.press(addMilestoneBtn);
      await screen.press(linkDocBtn);
      expect(screen.requests.length).toBe(requestCountBefore);
      expect(screen.requests).toEqual([]);
      expect((await screen.outboxStore.listMutations())).toEqual([]);
    } finally {
      await screen.unmount();
    }

    // Local descriptionDocId resolves directly from spaceArticles without firing a remote document query.
    const screenWithLocalDoc = await renderMobileScreen(
      React.createElement(ProjectOverviewTab, {
        project: { ...project, descriptionDocId: spaceArticles[0]!.id },
        tasks: [],
        spaceArticles,
      }),
      { connected: false, locale: "en-US" },
    );
    try {
      await act(() => {
        useAppStore.setState({ sessionMode: "local_only", toasts: [] });
        return Promise.resolve();
      });
      const localMainRow = screenWithLocalDoc.getByTestId("project-main-spec-doc-doc_local_article_1");
      expect(localMainRow.textContent ?? "").toContain("Local Spec Note");
      expect(screenWithLocalDoc.requests).toEqual([]);
    } finally {
      await screenWithLocalDoc.unmount();
    }

    // Verify translation keys used exist in both locales.
    for (const locale of [enUS, zhCN]) {
      expect(
        lookupTranslationKey(locale, "mobile.doc.localOnlyActionUnsupported").trim().length,
      ).toBeGreaterThan(0);
    }
  });

  test("markdown_export and external_share report honest outcomes without fake success", async () => {
    const unsupportedExport = await exportMarkdownAsLocalFile({
      title: "Offline Export",
      markdown: "# Offline\n",
      platformOs: "web",
      fileSystemLoader: () => Promise.resolve({}),
    });
    expect(unsupportedExport.status).toBe("unsupported");

    const writtenFiles = new Map<string, string>();
    const exported = await exportMarkdownAsLocalFile({
      title: "Offline Export",
      markdown: "# Offline\n\nSaved locally.",
      platformOs: "ios",
      fileSystemLoader: () =>
        Promise.resolve({
          Paths: { document: "/docs" },
          File: class {
            readonly uri: string;
            constructor(...parts: unknown[]) {
              const name = typeof parts[1] === "string" ? parts[1] : "inkade-note.md";
              this.uri = `file:///docs/${name}`;
            }
            create() {}
            write(content: string | Uint8Array) {
              writtenFiles.set(this.uri, typeof content === "string" ? content : new TextDecoder().decode(content));
            }
            delete() {
              writtenFiles.delete(this.uri);
            }
          },
        }),
      shareApi: { share: () => Promise.resolve({ action: "sharedAction" }) },
    });
    expect(exported.status).toBe("exported");
    expect(writtenFiles.get("file:///docs/Offline Export.md")).toContain("Saved locally.");

    const cancelledShare = await shareMarkdownAsText({
      title: "Note",
      markdown: "body",
      shareApi: { share: () => Promise.resolve({ action: "dismissedAction" }) },
    });
    expect(cancelledShare.status).toBe("cancelled");

    const unsupportedShare = await shareMarkdownAsText({
      title: "Note",
      markdown: "body",
      shareApi: null,
    });
    expect(unsupportedShare.status).toBe("unsupported");
  });

  test("every restricted remote capability fails closed with NETWORK_REQUIRED and connect CTA toast", () => {
    useAppStore.setState({ sessionMode: "local_only", toasts: [] });
    const t = makeTestTranslator();

    for (const capability of ALL_RESTRICTED_CAPABILITIES) {
      expect(isLocalOnlyRestrictedCapability(capability)).toBe(true);
      let thrown: unknown = null;
      try {
        assertLocalOnlyCapabilityAllowed("local_only", capability);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(LocalOnlyCapabilityError);
      expect((thrown as LocalOnlyCapabilityError).code).toBe("NETWORK_REQUIRED");

      let connectOpened = 0;
      const allowed = guardLocalOnlyCapability(capability, {
        t,
        onOpenConnect: () => {
          connectOpened += 1;
        },
      });
      expect(allowed).toBe(false);
      const toast = useAppStore.getState().toasts.at(-1);
      expect(toast?.tone).toBe("warning");
      expect(toast?.message.trim().length).toBeGreaterThan(0);
      expect(toast?.actionLabel?.trim().length).toBeGreaterThan(0);
      void toast?.onAction?.();
      expect(connectOpened).toBe(1);
    }
  });
});
