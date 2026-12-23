import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
} from "@inkade/core";
import {
  LocalToRemoteMigrationError,
  type LocalSidecarStatus,
  type MigrateLocalToRemoteInput,
  type MigrateLocalToRemoteResult,
  type MigrationCheckpoint,
  type MigrationClientLike,
  type MigrationTargetPreflight,
} from "@inkade/desktop/bridge";
import { initInkadeI18n } from "@inkade/i18n";
import { act, useState } from "react";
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
import { formatTimestamp } from "../shell/dates.ts";
import {
  DesktopModeOnboarding,
  LocalToRemoteMigrationWizard,
  MarkdownMirrorPanel,
  type MarkdownMirrorConfigState,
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
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          workspaceSchemaVersion: 1,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_1",
          syncEpoch: "ep_1",
          serverCurrentSeq: 0,
          scopeHash: "sc_1",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 0,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        });
      },
      push() {
        return Promise.resolve({
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_1",
          serverCurrentSeq: 0,
          results: [],
          workspaceSchemaVersion: 1,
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
              resolvedPath: "/Users/alice/Library/Mobile Documents/com~apple~CloudDocs/inkade",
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
            dataDir: input.dataDir ?? "/Users/alice/.inkade/data",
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

    expect(container.textContent).toContain("On this computer (recommended)");
    expect(container.textContent).toContain("Connect my server");
    expect(container.textContent).toContain("Start using it locally");
    expect(container.querySelector('[data-testid="desktop-sidecar-status-badge"]')?.textContent).toContain(
      "Local service not running",
    );
    // Storage concerns are folded away from the first screen: nothing to configure before starting.
    expect(container.querySelector('input[aria-label="Note folder"]')).toBeNull();
    expect(container.querySelector('[data-testid="desktop-local-advanced-panel"]')).toBeNull();

    const advancedToggle = container.querySelector<HTMLElement>('[data-testid="desktop-advanced-toggle"]');
    expect(advancedToggle).not.toBeNull();
    await clickButton(advancedToggle!);
    await flushUi();
    expect(advancedToggle?.getAttribute("aria-expanded")).toBe("true");

    const dataDirInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Note folder"]',
    );
    expect(dataDirInput).not.toBeNull();
    await act(async () => {
      setInputValue(dataDirInput!, "/Users/alice/Library/Mobile Documents/com~apple~CloudDocs/inkade");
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
      setInputValue(dataDirInput!, "/Users/alice/inkade-local");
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
    expect(container.querySelector('[data-testid="desktop-active-port"]')?.textContent).toContain(
      "4319",
    );

    // Collapsing advanced storage hides the raw port from the status badge and panel.
    await clickButton(advancedToggle!);
    await flushUi();
    expect(advancedToggle?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-testid="desktop-active-port"]')).toBeNull();
    const collapsedBadgeText =
      container.querySelector('[data-testid="desktop-sidecar-status-badge"]')?.textContent ?? "";
    expect(collapsedBadgeText).toContain("Local service running");
    expect(collapsedBadgeText).not.toContain("4319");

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
        createRemoteClient={() => ({
          ...makeFakeMigrationClient(),
          migration: {
            preflight: () =>
              Promise.resolve({
                workspaceId: asWorkspaceId("ws_remote"),
                state: "truly_empty" as const,
                pristineSeedDocuments: [],
                userDocumentCount: 0,
                userTaskCount: 0,
                userProjectCount: 0,
              }),
            purgePristineSeeds: () => Promise.resolve({ purgedDocumentIds: [] }),
          },
        })}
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
              objectTypes: 0,
              spaces: 1,
              workflowStates: 0,
              projects: 0,
              projectMilestones: 0,
              documents: 4,
              customObjects: 0,
              outlineNodes: 5,
              tasks: 0,
              entityTags: 0,
              entityComments: 2,
              entityLinks: 0,
              objectBlobs: 0,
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
    expect(startBtn?.disabled).toBe(true);
    await clickButton(container.querySelector<HTMLElement>('[data-testid="migration-preflight-btn"]')!);
    await flushUi();
    expect(container.querySelector('[data-testid="migration-preflight-callout"]')).not.toBeNull();
    expect(startBtn?.disabled).toBe(false);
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

  it("aborts stale preflight responses when input changes and requires matching preflight before submit", async () => {
    const remoteA = {
      ...makeFakeMigrationClient(),
      migration: {
        preflight: () =>
          Promise.resolve({
            workspaceId: asWorkspaceId("ws_a"),
            state: "truly_empty" as const,
            pristineSeedDocuments: [],
            userDocumentCount: 0,
            userTaskCount: 0,
            userProjectCount: 0,
          }),
        purgePristineSeeds: () => Promise.resolve({ purgedDocumentIds: [] }),
      },
    };
    const remoteB = {
      ...makeFakeMigrationClient(),
      migration: {
        preflight: () =>
          Promise.resolve({
            workspaceId: asWorkspaceId("ws_b"),
            state: "has_user_content" as const,
            pristineSeedDocuments: [],
            userDocumentCount: 9,
            userTaskCount: 1,
            userProjectCount: 0,
          }),
        purgePristineSeeds: () => Promise.resolve({ purgedDocumentIds: [] }),
      },
    };
    let resolveSlowA!: () => void;
    const slowA = new Promise<void>((resolve) => {
      resolveSlowA = resolve;
    });
    let urlSeenForA = "";
    const createRemoteClient = ({ serverUrl }: { readonly serverUrl: string; readonly token: string }) => {
      if (serverUrl.includes("server-a")) {
        urlSeenForA = serverUrl;
        return {
          ...makeFakeMigrationClient(),
          migration: {
            preflight: async () => {
              await slowA;
              return remoteA.migration.preflight();
            },
            purgePristineSeeds: () => Promise.resolve({ purgedDocumentIds: [] }),
          },
        };
      }
      return remoteB;
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <LocalToRemoteMigrationWizard
        bare
        createRemoteClient={createRemoteClient}
        localClient={makeFakeMigrationClient()}
        runMigration={() => Promise.reject(new Error("capture-only stub"))}
      />,
      { container },
    );
    await flushUi();
    const urlInput = container.querySelector<HTMLInputElement>('input[aria-label="Target Server URL"]')!;
    const tokenInput = container.querySelector<HTMLInputElement>('input[aria-label="API Access Token"]')!;
    await act(async () => {
      setInputValue(urlInput, "https://server-a.example.com");
      setInputValue(tokenInput, "tok_a");
      await Promise.resolve();
    });
    await clickButton(container.querySelector<HTMLElement>('[data-testid="migration-preflight-btn"]')!);
    expect(urlSeenForA).toBe("https://server-a.example.com");
    // Change target while A preflight is still pending.
    await act(async () => {
      setInputValue(urlInput, "https://server-b.example.com");
      await Promise.resolve();
    });
    await act(async () => {
      resolveSlowA();
      await slowA;
      await Promise.resolve();
    });
    await flushUi();
    expect(container.querySelector('[data-testid="migration-preflight-callout"]')).toBeNull();
    expect(container.querySelector<HTMLButtonElement>('[data-testid="migration-start-btn"]')?.disabled).toBe(true);

    await clickButton(container.querySelector<HTMLElement>('[data-testid="migration-preflight-btn"]')!);
    await flushUi();
    expect(container.querySelector('[data-testid="migration-preflight-callout"]')?.textContent).toContain("9 documents");
    expect(container.querySelector<HTMLButtonElement>('[data-testid="migration-start-btn"]')?.disabled).toBe(false);

    // Editing input again invalidates the completed preflight and disables submit.
    await act(async () => {
      setInputValue(tokenInput, "tok_b_changed");
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="migration-preflight-callout"]')).toBeNull();
    expect(container.querySelector<HTMLButtonElement>('[data-testid="migration-start-btn"]')?.disabled).toBe(true);
  });

  it("surfaces non-network local source count failures instead of silently swallowing them", async () => {
    const remote = {
      ...makeFakeMigrationClient(),
      migration: {
        preflight: () =>
          Promise.resolve({
            workspaceId: asWorkspaceId("ws_default"),
            state: "truly_empty" as const,
            pristineSeedDocuments: [],
            userDocumentCount: 0,
            userTaskCount: 0,
            userProjectCount: 0,
          }),
        purgePristineSeeds: () => Promise.resolve({ purgedDocumentIds: [] }),
      },
    };
    const localClient: MigrationClientLike = {
      ...makeFakeMigrationClient(),
      sync: {
        ...makeFakeMigrationClient().sync,
        pull: () => Promise.reject(new Error("local pull unauthorized 401")),
      },
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <LocalToRemoteMigrationWizard
        bare
        createRemoteClient={() => remote}
        localClient={localClient}
        runMigration={() => Promise.reject(new Error("capture-only stub"))}
      />,
      { container },
    );
    await flushUi();
    await act(async () => {
      setInputValue(container.querySelector<HTMLInputElement>('input[aria-label="Target Server URL"]')!, "https://inkade.example.com");
      setInputValue(container.querySelector<HTMLInputElement>('input[aria-label="API Access Token"]')!, "tok_secret_12345");
      await Promise.resolve();
    });
    await clickButton(container.querySelector<HTMLElement>('[data-testid="migration-preflight-btn"]')!);
    await flushUi();
    const diagnostic = container.querySelector<HTMLElement>('[data-testid="migration-local-source-diagnostic"]');
    expect(diagnostic).not.toBeNull();
    expect(diagnostic?.getAttribute("role")).toBe("alert");
    expect(diagnostic?.textContent).toContain("Failed to read local source counts");
  });

  it("renders desktop MarkdownMirrorPanel controls and reports the runtime result without owning a scheduler", async () => {
    const mirrorRuns: string[] = [];
    const configChanges: MarkdownMirrorConfigState[] = [];

    function MirrorHarness(): React.ReactElement {
      const [config, setConfig] = useState<MarkdownMirrorConfigState>({
        enabled: false,
        intervalMinutes: "15",
        targetDir: "/Users/alice/Documents/inkade-mirror",
      });
      const [lastMirroredAt, setLastMirroredAt] = useState<string | null>(null);
      const [lastSummary, setLastSummary] = useState<{
        documentCount: number; written: number; skipped: number; removed: number; conflicts: number;
      } | null>(null);
      return (
        <MarkdownMirrorPanel
          config={config}
          lastMirroredAt={lastMirroredAt}
          lastSummary={lastSummary}
          onConfigChange={(next) => { configChanges.push(next); setConfig(next); }}
          onRunMirrorNow={() => {
            mirrorRuns.push(config.targetDir);
            setLastMirroredAt("2026-12-07T02:15:00.000Z");
            setLastSummary({ documentCount: 7, written: 2, skipped: 1, removed: 0, conflicts: 0 });
          }}
          support="desktop"
        />
      );
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<MirrorHarness />, { container });
    await flushUi();

    expect(container.querySelector('[data-testid="mirror-last-run"]')?.textContent).toContain(
      "Not mirrored yet",
    );
    expect(container.querySelector('[data-testid="mirror-desktop-scheduler-note"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="mirror-web-notice"]')).toBeNull();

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

    expect(mirrorRuns).toEqual(["/Users/alice/Documents/inkade-mirror"]);
    const lastRunText = container.querySelector('[data-testid="mirror-last-run"]')?.textContent ?? "";
    expect(lastRunText).toContain(
      formatTimestamp("2026-12-07T02:15:00.000Z", { variant: "local-full" }),
    );
    expect(lastRunText).not.toContain("2026-12-07T02:15:00.000Z");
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
          config={{
            enabled: false,
            intervalMinutes: "15",
            targetDir: "/Users/alice/Documents/inkade-mirror",
          }}
          support="desktop"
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
    // Escape-hatch banner first, then the two config rows, then the status/footer block.
    expect(mirrorRows).toHaveLength(4);
    expect(mirrorRows[0]?.querySelector('[data-testid="mirror-escape-hatch"]')).not.toBeNull();
    expect(mirrorRows[0]?.className).toContain("px-4");
    expect(mirrorRows[0]?.className).not.toContain("p-4");
    expect(mirrorRows[1]?.getAttribute("data-control-family")).toBe("item");
    expect(mirrorRows[1]?.getAttribute("data-slot")).toBe("root");
    expect(mirrorRows[1]?.className).toContain("px-4");
    expect(mirrorRows[1]?.className).not.toContain("p-4");
    expect(mirrorRows[2]?.getAttribute("data-control-family")).toBe("item");
    expect(mirrorRows[2]?.getAttribute("data-slot")).toBe("root");
    expect(mirrorRows[2]?.className).toContain("px-4");
    expect(mirrorRows[2]?.className).not.toContain("p-4");
    const mirrorFooterRow = mirrorRows[3] ?? null;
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
