import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, asWorkspaceId, ENTITY_TYPE_MANIFEST_HASH } from "@inkade/core";
import {
  LocalToRemoteMigrationError,
  type LocalSidecarStatus,
  type MarkdownMirrorRunResult,
  type MigrateLocalToRemoteInput,
  type MigrateLocalToRemoteResult,
  type MigrationCheckpoint,
  type MigrationClientLike,
  type MigrationTargetPreflight,
} from "@inkade/desktop/bridge";
import { initInkadeI18n } from "@inkade/i18n";
import { act } from "react";
import {
  getEffectiveServerBaseUrl,
  getSidecarSecret,
  resetInkadeClient,
  setRemoteServerBaseUrl,
  setSidecarSecret,
} from "../../lib/api.ts";
import { clearDesktopRuntimePreferences } from "../../lib/desktop-runtime.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import {
  DesktopModeOnboarding,
  LocalToRemoteMigrationWizard,
  MarkdownMirrorPanel,
} from "./index.ts";

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const proto = Object.getPrototypeOf(input) as HTMLInputElement;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function clickButton(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

function makeFakeMigrationClient(): MigrationClientLike {
  return {
    sync: {
      pull() {
        return Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_1",
          syncEpoch: "ep_1",
          serverCurrentSeq: 0,
          scopeHash: "sc_1",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 0,
        });
      },
      push() {
        return Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_1",
          serverCurrentSeq: 0,
          results: [],
        });
      },
      uploadBlobChunk(sha256, chunkIndex, totalChunks, bytes) {
        return Promise.resolve({
          sha256,
          chunkIndex,
          totalChunks,
          receivedChunks: chunkIndex + 1,
          byteSize: bytes.byteLength,
          complete: true,
        });
      },
      getOversizeEntity(entityType, entityId) {
        return Promise.resolve({
          entityType,
          entityId,
          contentSha256: "sha",
          data: {},
        });
      },
    },
    attachments: {
      download() {
        return Promise.resolve(new Uint8Array());
      },
      upload() {
        return Promise.reject(new Error("Unexpected upload in UI stub"));
      },
    },
  };
}

describe("Wave 4D Desktop Onboarding, Migration Wizard & Markdown Mirror UI", () => {
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    setSidecarSecret(null);
    setRemoteServerBaseUrl(null);
    clearDesktopRuntimePreferences();
    resetInkadeClient();
    harness?.cleanup();
    harness = null;
  });

  it("renders dual-mode onboarding, blocks cloud-synced folders with a danger callout, starts safe local sidecar, and connects remote servers", async () => {
    let startCalls = 0;
    const connectedUrls: string[] = [];
    let currentStatus: LocalSidecarStatus = {
      running: false,
      url: null,
      port: null,
      pid: null,
      secret: null,
      dataDir: null,
      serverInstanceId: null,
      cloudSyncWarning: null,
    };

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <DesktopModeOnboarding
        checkCloudSync={(dir) => {
          if (dir.includes("CloudDocs")) {
            return Promise.resolve({
              isCloudSynced: true,
              provider: "iCloud Drive",
              resolvedPath: "/Users/euanguo/Library/Mobile Documents/com~apple~CloudDocs/inkade",
            });
          }
          return Promise.resolve({
            isCloudSynced: false,
            provider: null,
            resolvedPath: dir,
          });
        }}
        getSidecarStatus={() => Promise.resolve(currentStatus)}
        onConnectedRemote={(url) => {
          connectedUrls.push(url);
        }}
        startSidecar={(input) => {
          startCalls += 1;
          currentStatus = {
            running: true,
            url: "http://127.0.0.1:4319",
            port: 4319,
            pid: 12345,
            secret: "sec_onboarding_test",
            dataDir: input.dataDir ?? "/Users/euanguo/.inkade/data",
            serverInstanceId: "srv_local",
            cloudSyncWarning: null,
          };
          return Promise.resolve(currentStatus);
        }}
        stopSidecar={() => {
          currentStatus = { ...currentStatus, running: false, url: null, port: null, pid: null };
          return Promise.resolve(currentStatus);
        }}
      />,
      { container },
    );
    await flushUi();

    expect(container.textContent).toContain("Local Standalone Mode (Zero Setup)");
    expect(container.textContent).toContain("Connect Self-Hosted Server");
    expect(container.querySelector('[data-testid="desktop-sidecar-status-badge"]')?.textContent).toContain(
      "Sidecar stopped",
    );

    const dataDirInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Local Data Directory"]',
    );
    expect(dataDirInput).not.toBeNull();
    await act(async () => {
      setInputValue(dataDirInput!, "/Users/euanguo/Library/Mobile Documents/com~apple~CloudDocs/inkade");
      await Promise.resolve();
    });

    const startBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="desktop-start-sidecar-btn"]',
    );
    expect(startBtn).not.toBeNull();
    await clickButton(startBtn!);
    await flushUi();

    // Must block starting local sidecar and show red-card danger callout with provider & resolvedPath
    expect(startCalls).toBe(0);
    const blocker = container.querySelector('[data-testid="desktop-cloud-sync-blocker"]');
    expect(blocker).not.toBeNull();
    expect(blocker?.textContent).toContain("iCloud Drive");
    expect(blocker?.textContent).toContain("com~apple~CloudDocs/inkade");

    // Switching to clean local folder clears blocker and starts sidecar cleanly
    await act(async () => {
      setInputValue(dataDirInput!, "/Users/euanguo/inkade-local");
      await Promise.resolve();
    });
    await clickButton(startBtn!);
    await flushUi();

    expect(startCalls).toBe(1);
    expect(getEffectiveServerBaseUrl()).toBe("http://127.0.0.1:4319");
    expect(getSidecarSecret()).toBe("sec_onboarding_test");
    expect(container.querySelector('[data-testid="desktop-sidecar-status-badge"]')?.textContent).toContain(
      "4319",
    );

    // Switch to Self-Hosted Server tab and connect
    const remoteTabBtn = container.querySelector<HTMLElement>(
      '[data-testid="desktop-mode-remote-btn"]',
    );
    await clickButton(remoteTabBtn!);
    await flushUi();

    const remoteUrlInput = container.querySelector<HTMLInputElement>('input[aria-label="Server URL"]');
    expect(remoteUrlInput).not.toBeNull();
    await act(async () => {
      setInputValue(remoteUrlInput!, "https://vault.example.com");
      await Promise.resolve();
    });
    const connectBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="desktop-connect-remote-btn"]',
    );
    await clickButton(connectBtn!);
    await flushUi();

    expect(connectedUrls).toEqual(["https://vault.example.com"]);
  });

  it("supports Blank & Merge migration modes, reports progress, resumes failed migration from checkpoint, and shows completion summary", async () => {
    const partialCheckpoint: MigrationCheckpoint = {
      mode: "merge_existing",
      clientId: "mig_resume_1",
      targetWorkspaceId: asWorkspaceId("ws_remote"),
      idMapEntries: [["doc_a", "doc_remapped_01abcdefghijklmn"]],
      redirectedDocumentEntries: [],
      completedBlobSha256s: [],
      completedMutationIds: ["mig_spc_1", "mig_doc_1"],
      completedAttachmentIds: ["att_already_done_1"],
      skippedAttachmentIds: [],
      nextClientSeq: 4,
    };

    const migrationInvocations: MigrateLocalToRemoteInput[] = [];
    let attempt = 0;

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <LocalToRemoteMigrationWizard
        createRemoteClient={() => makeFakeMigrationClient()}
        localClient={makeFakeMigrationClient()}
        runMigration={(input) => {
          attempt += 1;
          migrationInvocations.push(input);
          input.onProgress?.({
            phase: "pushing_entities",
            done: 4,
            total: 9,
            currentItem: "document",
          });
          if (attempt === 1) {
            return Promise.reject(
              new LocalToRemoteMigrationError(
                "MIGRATION_STEP_FAILED",
                "Temporary network drop during attachments",
                partialCheckpoint,
              ),
            );
          }
          input.onProgress?.({
            phase: "complete",
            done: 1,
            total: 1,
          });
          const doneResult: MigrateLocalToRemoteResult = {
            mode: input.mode,
            targetWorkspaceId: asWorkspaceId("ws_remote"),
            remappedIdsCount: 3,
            migratedEntities: 12,
            migratedEntitiesByType: {
              workspaces: 0,
              spaces: 1,
              workflowStates: 0,
              projects: 0,
              projectMilestones: 0,
              documents: 4,
              outlineNodes: 5,
              tasks: 0,
              entityTags: 0,
              entityComments: 2,
              entityLinks: 0,
              entityAttachments: 0,
              entityPropertySchemas: 0,
              documentTemplates: 0,
              savedViews: 0,
              workspaceTags: 0,
              userPreferences: 0,
            },
            reconciliation: {
              verified: true,
              protocolVersion: 2,
              entityTypeManifestHash: "test-manifest",
              totalSourceActive: 12,
              totalTargetExpected: 12,
              totalTargetPushed: 12,
              totalTargetVerified: 12,
              byEntityType: {} as MigrateLocalToRemoteResult["reconciliation"]["byEntityType"],
            },
            assignedTaskFields: {},
            uploadedAttachments: 1,
            skippedAttachments: 1,
            warnings: [],
            checkpoint: partialCheckpoint,
            idMap: new Map(partialCheckpoint.idMapEntries),
          };
          return Promise.resolve(doneResult);
        }}
      />,
      { container },
    );
    await flushUi();

    // Select merge_existing strategy
    const mergeBtn = container.querySelector<HTMLElement>(
      '[data-testid="migration-mode-merge-btn"]',
    );
    await clickButton(mergeBtn!);
    await flushUi();
    expect(mergeBtn?.getAttribute("aria-pressed")).toBe("true");

    const urlInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Target Server URL"]',
    );
    const tokenInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="API Access Token"]',
    );
    await act(async () => {
      setInputValue(urlInput!, "https://inkade.example.com");
      setInputValue(tokenInput!, "tok_secret_12345");
      await Promise.resolve();
    });

    const startBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="migration-start-btn"]',
    );
    await clickButton(startBtn!);
    await flushUi();

    // Error callout + Resume from Checkpoint button appear with saved progressbar state
    const errorCallout = container.querySelector('[data-testid="migration-error-callout"]');
    expect(errorCallout?.textContent).toContain("Temporary network drop during attachments");
    expect(errorCallout?.textContent).toContain("1 completed attachments");
    const progressBar = container.querySelector('[role="progressbar"]');
    expect(progressBar?.getAttribute("aria-valuenow")).toBe("44");

    const resumeBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="migration-resume-btn"]',
    );
    expect(resumeBtn).not.toBeNull();
    await clickButton(resumeBtn!);
    await flushUi();

    expect(migrationInvocations).toHaveLength(2);
    expect(migrationInvocations[1]?.mode).toBe("merge_existing");
    expect(migrationInvocations[1]?.checkpoint).toEqual(partialCheckpoint);

    const summary = container.querySelector('[data-testid="migration-complete-summary"]');
    expect(summary?.textContent).toContain("Migrated entities: 12");
    expect(summary?.textContent).toContain("Remapped IDs: 3");
    expect(summary?.textContent).toContain("Uploaded attachments: 1");
    expect(summary?.textContent).toContain("Skipped completed attachments: 1");
  });

  it("preflights pristine seeds and only passes clear_pristine_seeds after explicit user authorization", async () => {
    const pristine = {
      workspaceId: asWorkspaceId("ws_default"),
      state: "pristine_seeded_only" as const,
      pristineSeedDocuments: [
        { documentId: asDocumentId("doc_seed_welcome"), seedKey: "welcome-to-inkade", seedVersion: 1, title: "Welcome to Inkade" },
        { documentId: asDocumentId("doc_seed_daily"), seedKey: "daily-outline:2026-12-15", seedVersion: 1, title: "Daily · 2026-12-15" },
      ],
      userDocumentCount: 0,
      userTaskCount: 0,
      userProjectCount: 0,
    };
    const remote = {
      ...makeFakeMigrationClient(),
      migration: {
        preflight: () => Promise.resolve(pristine),
        purgePristineSeeds: () => Promise.resolve({ purgedDocumentIds: [] }),
      },
    };
    const invocations: MigrateLocalToRemoteInput[] = [];

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <LocalToRemoteMigrationWizard
        bare
        createRemoteClient={() => remote}
        localClient={makeFakeMigrationClient()}
        runMigration={(input) => {
          invocations.push(input);
          return Promise.reject(new Error("capture-only stub"));
        }}
      />,
      { container },
    );
    await flushUi();

    await act(async () => {
      setInputValue(
        container.querySelector<HTMLInputElement>('input[aria-label="Target Server URL"]')!,
        "https://inkade.example.com",
      );
      setInputValue(
        container.querySelector<HTMLInputElement>('input[aria-label="API Access Token"]')!,
        "tok_secret_12345",
      );
      await Promise.resolve();
    });

    await clickButton(container.querySelector<HTMLElement>('[data-testid="migration-preflight-btn"]')!);
    await flushUi();
    const callout = container.querySelector<HTMLElement>('[data-testid="migration-preflight-callout"]');
    expect(callout?.textContent).toContain("2 unedited example documents");
    const checkbox = container.querySelector<HTMLInputElement>('[data-testid="migration-clear-seeds-checkbox"]');
    expect(checkbox).not.toBeNull();

    await clickButton(container.querySelector<HTMLElement>('[data-testid="migration-start-btn"]')!);
    await flushUi();
    expect(invocations[0]?.blankRemoteSeedPolicy).toBeUndefined();
    expect(container.querySelector('[data-testid="migration-pristine-seeds-hint"]')).not.toBeNull();

    await act(async () => {
      checkbox!.click();
      await Promise.resolve();
    });
    await clickButton(container.querySelector<HTMLElement>('[data-testid="migration-start-btn"]')!);
    await flushUi();
    expect(invocations[1]?.blankRemoteSeedPolicy).toBe("clear_pristine_seeds");
  });

  it("preflight blocks a target with user content and accepts a truly empty target", async () => {
    let preflightResult: MigrationTargetPreflight = {
      workspaceId: asWorkspaceId("ws_default"),
      state: "has_user_content" as const,
      pristineSeedDocuments: [],
      userDocumentCount: 1,
      userTaskCount: 3,
      userProjectCount: 2,
    };
    const remote = {
      ...makeFakeMigrationClient(),
      migration: {
        preflight: () => Promise.resolve(preflightResult),
        purgePristineSeeds: () => Promise.resolve({ purgedDocumentIds: [] }),
      },
    };

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <LocalToRemoteMigrationWizard
        bare
        createRemoteClient={() => remote}
        localClient={makeFakeMigrationClient()}
        runMigration={() => Promise.reject(new Error("capture-only stub"))}
      />,
      { container },
    );
    await flushUi();
    await act(async () => {
      setInputValue(
        container.querySelector<HTMLInputElement>('input[aria-label="Target Server URL"]')!,
        "https://inkade.example.com",
      );
      setInputValue(
        container.querySelector<HTMLInputElement>('input[aria-label="API Access Token"]')!,
        "tok_secret_12345",
      );
      await Promise.resolve();
    });

    await clickButton(container.querySelector<HTMLElement>('[data-testid="migration-preflight-btn"]')!);
    await flushUi();
    expect(container.querySelector('[data-testid="migration-preflight-callout"]')?.textContent).toContain("1 documents, 3 tasks, 2 projects");
    expect(container.querySelector('[data-testid="migration-clear-seeds-checkbox"]')).toBeNull();

    preflightResult = {
      ...preflightResult,
      state: "truly_empty" as const,
      userDocumentCount: 0,
      userTaskCount: 0,
      userProjectCount: 0,
    };
    await act(async () => {
      setInputValue(
        container.querySelector<HTMLInputElement>('input[aria-label="API Access Token"]')!,
        "tok_secret_123456",
      );
      await Promise.resolve();
    });
    await clickButton(container.querySelector<HTMLElement>('[data-testid="migration-preflight-btn"]')!);
    await flushUi();
    expect(container.querySelector('[data-testid="migration-preflight-callout"]')?.textContent).toContain("empty and ready");
  });

  it("renders MarkdownMirrorPanel controls, runs mirror now, updates stats/timestamp, and renders cleanly in zh-CN", async () => {
    const mirrorRuns: string[] = [];
    const configChanges: Array<{ enabled: boolean; intervalMinutes: string; targetDir: string }> = [];

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <MarkdownMirrorPanel
        initialTargetDir="/Users/euanguo/Documents/inkade-mirror"
        onConfigChange={(cfg) => configChanges.push(cfg)}
        onRunMirrorNow={({ targetDir }) => {
          mirrorRuns.push(targetDir);
          const run: MarkdownMirrorRunResult = {
            mirroredAt: "2026-12-07T02:15:00.000Z",
            targetDir,
            documentCount: 7,
            writtenFiles: ["notes/Spec-1.md", "notes/Spec-2.md"],
            skippedFiles: ["notes/Unchanged-3.md"],
            removedFiles: [],
            manifest: {
              mirroredAt: "2026-12-07T02:15:00.000Z",
              documentCount: 7,
              sha256ByDocId: {},
              relativePathByDocId: {},
            },
          };
          return Promise.resolve(run);
        }}
      />,
      { container },
    );
    await flushUi();

    expect(container.querySelector('[data-testid="mirror-last-run"]')?.textContent).toContain(
      "Not mirrored yet",
    );

    const mirrorSwitch = container.querySelector<HTMLElement>(
      '[data-testid="mirror-enable-switch"]',
    );
    await clickButton(mirrorSwitch!);
    await flushUi();
    expect(configChanges.at(-1)?.enabled).toBe(true);

    const mirrorNowBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="mirror-run-now-btn"]',
    );
    await clickButton(mirrorNowBtn!);
    await flushUi();

    expect(mirrorRuns).toEqual(["/Users/euanguo/Documents/inkade-mirror"]);
    expect(container.querySelector('[data-testid="mirror-last-run"]')?.textContent).toContain(
      "2026-12-07T02:15:00.000Z",
    );
    expect(container.querySelector('[data-testid="mirror-stats-summary"]')?.textContent).toContain(
      "7 documents",
    );

    // Verify zh-CN i18n rendering works cleanly
    await act(async () => {
      initInkadeI18n("zh-CN");
      await Promise.resolve();
    });
    await flushUi();
    expect(container.textContent).toContain("定时纯 Markdown 逃生镜像");
    expect(container.textContent).toContain("立即镜像");
  });

  it("renders bare desktop onboarding, migration wizard, and markdown mirror panel without double p-4 padding", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <>
        <MarkdownMirrorPanel
          bare
          initialTargetDir="/Users/euanguo/Documents/inkade-mirror"
          onRunMirrorNow={({ targetDir }) =>
            Promise.resolve({
              mirroredAt: "2026-12-07T02:15:00.000Z",
              targetDir,
              documentCount: 0,
              writtenFiles: [],
              skippedFiles: [],
              removedFiles: [],
              manifest: {
                mirroredAt: "2026-12-07T02:15:00.000Z",
                documentCount: 0,
                sha256ByDocId: {},
                relativePathByDocId: {},
              },
            })
          }
        />
        <DesktopModeOnboarding
          bare
          initialStatus={{
            running: false,
            url: null,
            port: null,
            pid: null,
            secret: null,
            dataDir: null,
            serverInstanceId: null,
            cloudSyncWarning: null,
          }}
        />
        <LocalToRemoteMigrationWizard bare localClient={makeFakeMigrationClient()} />
      </>,
      { container },
    );
    await flushUi();

    const mirrorPanel = container.querySelector<HTMLElement>('[data-testid="desktop-markdown-mirror-panel"]');
    expect(mirrorPanel).not.toBeNull();
    expect(mirrorPanel!.className).toContain("divide-y");
    expect(mirrorPanel!.className).not.toContain("p-4");
    expect(mirrorPanel!.className).not.toContain("sm:p-5");
    expect(mirrorPanel!.className).not.toContain("space-y-4");
    const mirrorRows = Array.from(mirrorPanel!.children) as HTMLElement[];
    expect(mirrorRows).toHaveLength(3);
    expect(mirrorRows[0]?.getAttribute("data-control-family")).toBe("item");
    expect(mirrorRows[0]?.getAttribute("data-slot")).toBe("root");
    expect(mirrorRows[0]?.className).toContain("px-4");
    expect(mirrorRows[0]?.className).not.toContain("p-4");
    expect(mirrorRows[1]?.getAttribute("data-control-family")).toBe("item");
    expect(mirrorRows[1]?.getAttribute("data-slot")).toBe("root");
    expect(mirrorRows[1]?.className).toContain("px-4");
    expect(mirrorRows[1]?.className).not.toContain("p-4");
    const mirrorFooterRow = mirrorRows[2] ?? null;
    expect(mirrorFooterRow?.className).toContain("px-4");
    expect(mirrorFooterRow?.className).toContain("py-3.5");
    expect(mirrorFooterRow?.className).toContain("sm:px-5");
    expect(mirrorFooterRow?.className).not.toContain("p-4");

    const onboardingPanel = container.querySelector<HTMLElement>('[data-testid="desktop-mode-onboarding"]');
    expect(onboardingPanel).not.toBeNull();
    expect(onboardingPanel!.className).toContain("px-4");
    expect(onboardingPanel!.className).toContain("py-3.5");
    expect(onboardingPanel!.className).toContain("sm:px-5");
    expect(onboardingPanel!.className).not.toContain("p-4");
    expect(onboardingPanel!.className).not.toContain("sm:p-5");

    const migrationPanel = container.querySelector<HTMLElement>('[data-testid="desktop-migration-wizard"]');
    expect(migrationPanel).not.toBeNull();
    expect(migrationPanel!.className).toContain("px-4");
    expect(migrationPanel!.className).toContain("py-3.5");
    expect(migrationPanel!.className).toContain("sm:px-5");
    expect(migrationPanel!.className).not.toContain("p-4");
    expect(migrationPanel!.className).not.toContain("sm:p-5");
  });
});
