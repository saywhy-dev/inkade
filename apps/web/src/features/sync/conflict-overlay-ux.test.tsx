import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId, asSpaceId, sha256Hex, type OutlineNode, type Space, type SpaceId } from "@inkade/core";
import type { LocalReplicaStore, OutboxMutationRecord, SyncEngineState } from "@inkade/sync-engine";
import { act, useState } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { useConflictDocumentIdentities } from "./conflict-document-identity.ts";
import { ConflictResolutionDialog } from "./ConflictResolutionDialog.tsx";
import { SyncStatusPill } from "./SyncStatusPill.tsx";
import type { ConflictDocumentIdentity } from "./types.ts";

const LINKED_TITLE = "Weekly Review";
const SPACE_ALPHA = { id: asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1"), name: "Research Lab" };
const SPACE_BETA = { id: asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA2"), name: "Field Notes" };

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function makeSyncState(overrides: Partial<SyncEngineState> = {}): SyncEngineState {
  return {
    phase: "idle",
    online: true,
    isLeader: true,
    namespace: "ns_1234567890abcdef",
    clientId: "cli_test_01",
    serverInstanceId: "srv_test_01",
    syncEpoch: "ep_2026_01",
    lastSeq: 42,
    bootstrapComplete: true,
    pendingCount: 0,
    inFlightCount: 0,
    conflictCount: 0,
    deadLetterCount: 0,
    pendingBlobCount: 0,
    mergeReviewCount: 0,
    lastSyncAt: WEB_TEST_ISO,
    lastError: null,
    quotaDegradedLevel: 0,
    droppedLegacyMutationsCount: 0,
    protocolMismatchBlocked: false,
    blockedReason: null,
    protocolMismatch: null,
    ...overrides,
  };
}

function makeConflict(mutationId: string, docId: string): OutboxMutationRecord {
  const localContent = "# Weekly Review\n\nLocal offline rewrite of the shared section.";
  return {
    mutationId,
    clientId: "cli_test_01",
    clientSeq: 7,
    partitionKey: `doc:${docId}`,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: asDocumentId(docId),
      baseVersion: 3,
      baseContentSha256: sha256Hex("base draft"),
      contentMarkdown: localContent,
      contentSha256: sha256Hex(localContent),
      referencedAttachmentIds: [],
    },
    status: "conflict",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    conflictDetail: {
      entityId: asDocumentId(docId),
      baseVersion: 3,
      serverVersion: 5,
      localContentMarkdown: localContent,
      serverContentMarkdown: "# Weekly Review\n\nServer rewrite of the shared section.",
      reason: "overlapping_changes",
      detectedAt: WEB_TEST_ISO,
    },
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
  };
}

const OUTLINE_NODE_ID = "nod_01ARZ3NDEKTSV4RRFFQ69G5FA1";
const OUTLINE_LOCAL = "Local offline outline rewrite";

function makeOutlineConflict(mutationId: string, docId: string): OutboxMutationRecord {
  const documentId = asDocumentId(docId);
  const nodeId = asOutlineNodeId(OUTLINE_NODE_ID);
  const serverNode: OutlineNode = {
    id: nodeId,
    documentId,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "Server outline rewrite",
    contentText: "Server outline rewrite",
    checked: false,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    deletedAt: null,
    noteMarkdown: "",
    noteText: "",
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
  };
  return {
    mutationId,
    clientId: "cli_test_01",
    clientSeq: 8,
    partitionKey: `doc:${docId}`,
    dependsOn: [],
    op: {
      op: "outline.batch",
      entityId: documentId,
      operations: [
        {
          op: "update",
          nodeId,
          contentMarkdown: OUTLINE_LOCAL,
          baseFields: { contentMarkdown: "base decision" },
          baseUpdatedAt: WEB_TEST_ISO,
          baseDeletedAt: null,
        },
      ],
    },
    status: "conflict",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    conflictDetail: {
      entityId: documentId,
      baseVersion: 3,
      serverVersion: 5,
      localContentMarkdown: OUTLINE_LOCAL,
      serverContentMarkdown: serverNode.contentMarkdown,
      reason: "outline_field_diverged",
      detectedAt: WEB_TEST_ISO,
      nodeId,
      outline: {
        documentId,
        nodeId,
        kind: "field_diverged",
        fields: [
          {
            field: "contentMarkdown",
            baseValue: "base decision",
            serverValue: serverNode.contentMarkdown,
            localValue: OUTLINE_LOCAL,
          },
        ],
        baseVersion: 3,
        serverVersion: 5,
        serverUpdatedAt: serverNode.updatedAt,
        serverNode,
        baseContentMarkdown: "base decision",
        serverContentMarkdown: serverNode.contentMarkdown,
        localContentMarkdown: OUTLINE_LOCAL,
      },
    },
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
  };
}

function makeIdentity(
  mutationId: string,
  entityId: string,
  space: { readonly id: SpaceId; readonly name: string },
): ConflictDocumentIdentity {
  return {
    mutationId,
    entityId,
    title: LINKED_TITLE,
    kind: "article",
    spaceId: space.id,
    spaceName: space.name,
    diff: { additions: 1, deletions: 1, changedSections: 1 },
  };
}

interface LayersHarnessProps {
  readonly conflicts: readonly OutboxMutationRecord[];
  readonly identities: Readonly<Record<string, ConflictDocumentIdentity>>;
}

/**
 * Mirrors the production layering contract: one sync pill trigger, one conflict layer, and a
 * focus-return hook to the pill trigger (never to the popover action button that just unmounted).
 */
function ConflictLayersHarness({ conflicts, identities }: LayersHarnessProps): React.ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <SyncStatusPill
        onOpenConflicts={() => setOpen(true)}
        state={makeSyncState({ conflictCount: conflicts.length })}
        suppressMenu={open}
      />
      <ConflictResolutionDialog
        conflicts={conflicts}
        documentIdentities={identities}
        onAcceptServer={() => {}}
        onDuplicateAsNew={() => {}}
        onKeepLocal={() => {}}
        onManualMerge={() => {}}
        onOpenChange={setOpen}
        open={open}
        resolveReturnFocus={() => document.querySelector<HTMLElement>('[data-testid="sync-status-pill"]')}
      />
    </div>
  );
}

function isLayerActive(element: HTMLElement | null): boolean {
  if (!element) return false;
  return element.isConnected && element.closest("[data-closed]") === null;
}

function makeSpace(id: SpaceId, name: string): Space {
  return {
    id,
    workspaceId: "wsn_01ARZ3NDEKTSV4RRFFQ69G5FA1" as Space["workspaceId"],
    parentId: null,
    slug: name.toLowerCase().replaceAll(" ", "-"),
    name,
    sortOrder: 0,
    archivedAt: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    icon: null,
    color: null,
    defaultKind: null,
    guidanceDocId: null,
  };
}

function makeReplicaStore(
  documents: Readonly<Record<string, { readonly title: string; readonly spaceId: string }>>,
): LocalReplicaStore {
  return {
    getEntity: (_entityType: string, entityId: string) => {
      const document = documents[entityId];
      return Promise.resolve(
        document
          ? {
              data: {
                id: entityId,
                title: document.title,
                kind: "article",
                spaceId: document.spaceId,
                visibility: "user",
                trustTier: "owner_authored",
                ownerAttestedAt: null,
                ownerAttestedBy: null,
                ownerAttestedHash: null,
                triage: null,
                icon: null,
                docStatus: null,
                sourceUrl: null,
                sourceMeta: null,
                properties: null,
                trashGeneration: null,
              },
              spaceId: document.spaceId,
            }
          : null,
      );
    },
  } as unknown as LocalReplicaStore;
}

function IdentityProbe({
  conflicts,
  store,
}: {
  readonly conflicts: readonly OutboxMutationRecord[];
  readonly store: LocalReplicaStore;
}): React.ReactElement {
  const identities = useConflictDocumentIdentities(store, conflicts, [
    makeSpace(SPACE_ALPHA.id, SPACE_ALPHA.name),
    makeSpace(SPACE_BETA.id, SPACE_BETA.name),
  ]);
  return <pre data-testid="conflict-identities">{JSON.stringify(identities)}</pre>;
}

describe("P1-14 conflict overlay layering & readable document identity", () => {
  let harness: WebDomHarness;
  let mounted: RenderedAppHandle | null = null;

  beforeAll(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterAll(() => {
    harness.cleanup();
  });

  beforeEach(() => {
    harness.reset();
  });

  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("closes the sync popover before opening the conflict dialog, keeps one active layer, and returns focus to the pill", async () => {
    const conflicts = [
      makeConflict("mut_conflict_alpha", "doc_01ARZ3NDEKTSV4RRFFQ69G5FA1"),
      makeConflict("mut_conflict_beta", "doc_01ARZ3NDEKTSV4RRFFQ69G5FA2"),
    ];
    const identities: Record<string, ConflictDocumentIdentity> = {
      mut_conflict_alpha: makeIdentity("mut_conflict_alpha", conflicts[0]!.conflictDetail!.entityId, SPACE_ALPHA),
      mut_conflict_beta: makeIdentity("mut_conflict_beta", conflicts[1]!.conflictDetail!.entityId, SPACE_BETA),
    };

    mounted = await renderWithApp(
      <ConflictLayersHarness conflicts={conflicts} identities={identities} />,
    );
    await flushUi(3);

    const trigger = document.body.querySelector<HTMLButtonElement>('[data-testid="sync-status-pill"]');
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger!.click();
      await Promise.resolve();
    });
    await flushUi(4);

    const popover = document.body.querySelector<HTMLElement>('[data-testid="sync-status-popover"]');
    expect(popover).not.toBeNull();
    const resolveButton = Array.from(popover!.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.includes("Resolve conflicts"),
    );
    expect(resolveButton).toBeDefined();

    await act(async () => {
      resolveButton!.click();
      await Promise.resolve();
    });
    await flushUi(8);

    const drawer = document.body.querySelector<HTMLElement>('[data-testid="conflict-resolution-dialog"]');
    expect(drawer).not.toBeNull();
    expect(drawer!.getAttribute("aria-modal")).toBe("true");
    expect(
      isLayerActive(document.body.querySelector<HTMLElement>('[data-testid="sync-status-popover"]')),
    ).toBe(false);

    const identityRegion = drawer!.querySelector<HTMLElement>('[data-testid="conflict-document-identity"]');
    expect(identityRegion).not.toBeNull();
    expect(identityRegion!.textContent).toContain(LINKED_TITLE);
    expect(identityRegion!.textContent).toContain(SPACE_ALPHA.name);
    expect(identityRegion!.textContent).not.toContain("doc_");
    expect(drawer!.textContent).not.toContain("duplicateOf");

    expect(drawer!.contains(document.activeElement)).toBe(true);

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      await Promise.resolve();
    });
    await flushUi(8);

    await waitForCondition(
      () => document.body.querySelector('[data-testid="conflict-resolution-dialog"]') === null,
      { label: "conflict dialog unmounts after Escape" },
    );
    expect(document.activeElement).toBe(trigger);
    expect(
      isLayerActive(document.body.querySelector<HTMLElement>('[data-testid="sync-status-popover"]')),
    ).toBe(false);
  });

  it("distinguishes same-titled conflicts by space name and never renders raw ids as the primary identity", async () => {
    const conflicts = [
      makeConflict("mut_conflict_alpha", "doc_01ARZ3NDEKTSV4RRFFQ69G5FA1"),
      makeConflict("mut_conflict_beta", "doc_01ARZ3NDEKTSV4RRFFQ69G5FA2"),
    ];
    const identities: Record<string, ConflictDocumentIdentity> = {
      mut_conflict_alpha: makeIdentity("mut_conflict_alpha", conflicts[0]!.conflictDetail!.entityId, SPACE_ALPHA),
      mut_conflict_beta: makeIdentity("mut_conflict_beta", conflicts[1]!.conflictDetail!.entityId, SPACE_BETA),
    };

    mounted = await renderWithApp(
      <ConflictResolutionDialog
        conflicts={conflicts}
        documentIdentities={identities}
        onAcceptServer={() => {}}
        onDuplicateAsNew={() => {}}
        onKeepLocal={() => {}}
        onManualMerge={() => {}}
        onOpenChange={() => {}}
        open={true}
      />,
    );
    await flushUi(4);

    const drawer = document.body.querySelector<HTMLElement>('[data-testid="conflict-resolution-dialog"]');
    expect(drawer).not.toBeNull();
    const identityRegion = drawer!.querySelector<HTMLElement>('[data-testid="conflict-document-identity"]');
    expect(identityRegion!.textContent).toContain(SPACE_ALPHA.name);
    expect(identityRegion!.textContent).toContain("Article");

    const diffSummary = drawer!.querySelector<HTMLElement>('[data-testid="conflict-diff-summary"]');
    expect(diffSummary).not.toBeNull();
    expect(diffSummary!.textContent).toContain("+1");
    expect(diffSummary!.textContent).toContain("-1");

    const technical = drawer!.querySelector<HTMLDetailsElement>('[data-testid="conflict-technical-details"]');
    expect(technical).not.toBeNull();
    expect(technical!.open).toBe(false);
    expect(technical!.textContent).toContain("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");

    const nextButton = drawer!.querySelector<HTMLButtonElement>('button[aria-label="Next conflict"]');
    expect(nextButton).not.toBeNull();
    await act(async () => {
      nextButton!.click();
      await Promise.resolve();
    });
    await flushUi(3);

    const nextIdentity = document.body.querySelector<HTMLElement>('[data-testid="conflict-document-identity"]');
    expect(nextIdentity!.textContent).toContain(SPACE_BETA.name);
    expect(nextIdentity!.textContent).not.toContain(SPACE_ALPHA.name);
  });

  it("resolves readable titles, space names, and diff summaries from the local replica", async () => {
    const conflicts = [
      makeConflict("mut_conflict_alpha", "doc_01ARZ3NDEKTSV4RRFFQ69G5FA1"),
      makeConflict("mut_conflict_beta", "doc_01ARZ3NDEKTSV4RRFFQ69G5FA2"),
    ];
    const store = makeReplicaStore({
      doc_01ARZ3NDEKTSV4RRFFQ69G5FA1: { title: LINKED_TITLE, spaceId: SPACE_ALPHA.id },
      doc_01ARZ3NDEKTSV4RRFFQ69G5FA2: { title: LINKED_TITLE, spaceId: SPACE_BETA.id },
    });

    mounted = await renderWithApp(<IdentityProbe conflicts={conflicts} store={store} />);
    let identities: Readonly<Record<string, ConflictDocumentIdentity>> | null = null;
    for (let attempt = 0; attempt < 40 && !identities; attempt += 1) {
      await flushUi(1);
      const raw = document.body.querySelector<HTMLElement>('[data-testid="conflict-identities"]')?.textContent;
      if (raw && raw.includes(SPACE_ALPHA.name)) {
        identities = JSON.parse(raw) as Readonly<Record<string, ConflictDocumentIdentity>>;
      }
    }
    expect(identities).not.toBeNull();
    expect(identities!.mut_conflict_alpha?.title).toBe(LINKED_TITLE);
    expect(identities!.mut_conflict_alpha?.spaceName).toBe(SPACE_ALPHA.name);
    expect(identities!.mut_conflict_beta?.spaceName).toBe(SPACE_BETA.name);
    expect(identities!.mut_conflict_alpha?.diff).toEqual({
      additions: 1,
      deletions: 1,
      changedSections: 1,
    });
  });

  it("hides duplicate-as-new for outline conflicts while keeping the other three resolutions", async () => {
    const conflicts = [makeOutlineConflict("mut_outline_alpha", "doc_01ARZ3NDEKTSV4RRFFQ69G5FA1")];
    mounted = await renderWithApp(
      <ConflictResolutionDialog
        conflicts={conflicts}
        onAcceptServer={() => {}}
        onDuplicateAsNew={() => {}}
        onKeepLocal={() => {}}
        onManualMerge={() => {}}
        onOpenChange={() => {}}
        open={true}
      />,
    );
    await flushUi(4);

    const drawer = document.body.querySelector<HTMLElement>('[data-testid="conflict-resolution-dialog"]');
    expect(drawer).not.toBeNull();
    expect(drawer!.querySelector('[data-testid="conflict-duplicate-hint"]')).toBeNull();
    const labels = Array.from(drawer!.querySelectorAll("button")).map(
      (button) => button.textContent ?? "",
    );
    expect(labels.some((label) => label.includes("Save as duplicate"))).toBe(false);
    expect(labels.some((label) => label.includes("Keep local"))).toBe(true);
    expect(labels.some((label) => label.includes("Accept server"))).toBe(true);
    expect(labels.some((label) => label.includes("Manual merge"))).toBe(true);
  });

  it("keeps duplicate-as-new available for article conflicts", async () => {
    const conflicts = [makeConflict("mut_article_dup", "doc_01ARZ3NDEKTSV4RRFFQ69G5FA1")];
    mounted = await renderWithApp(
      <ConflictResolutionDialog
        conflicts={conflicts}
        onAcceptServer={() => {}}
        onDuplicateAsNew={() => {}}
        onKeepLocal={() => {}}
        onManualMerge={() => {}}
        onOpenChange={() => {}}
        open={true}
      />,
    );
    await flushUi(4);

    const drawer = document.body.querySelector<HTMLElement>('[data-testid="conflict-resolution-dialog"]');
    expect(drawer).not.toBeNull();
    expect(drawer!.querySelector('[data-testid="conflict-duplicate-hint"]')).not.toBeNull();
    const labels = Array.from(drawer!.querySelectorAll("button")).map(
      (button) => button.textContent ?? "",
    );
    expect(labels.some((label) => label.includes("Save as duplicate"))).toBe(true);
  });

  it("renders localized metadata comparison and hides manual merge/duplicate for document object.patch conflicts", async () => {
    const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA9");
    const patchConflict: OutboxMutationRecord = {
      mutationId: "mut_patch_conf_1",
      clientId: "cli_test_01",
      clientSeq: 9,
      partitionKey: `doc:${docId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: docId,
        expectedVersion: 1,
        patch: { triagePatch: { archived: true } },
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      conflictDetail: {
        entityId: docId,
        baseVersion: 1,
        serverVersion: 2,
        reason: "metadata_version_conflict",
        serverContentMarkdown: "Stable body",
        localContentMarkdown: "Stable body",
        detectedAt: WEB_TEST_ISO,
        serverEntity: {
          id: docId,
          title: "Remote Edited Title",
          spaceId: SPACE_ALPHA.id,
          version: 2,
          triage: { archived: false, snoozedUntil: null, markedUnread: false },
        },
      },
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    };
    const keepLocalCalls: string[] = [];
    const acceptServerCalls: string[] = [];

    mounted = await renderWithApp(
      <ConflictResolutionDialog
        conflicts={[patchConflict]}
        onAcceptServer={(id) => {
          acceptServerCalls.push(id);
        }}
        onDuplicateAsNew={() => {}}
        onKeepLocal={(id) => {
          keepLocalCalls.push(id);
        }}
        onManualMerge={() => {}}
        onOpenChange={() => {}}
        open={true}
      />,
    );
    await flushUi(4);

    const drawer = document.body.querySelector<HTMLElement>('[data-testid="conflict-resolution-dialog"]');
    expect(drawer).not.toBeNull();
    expect(drawer!.querySelector('[data-testid="conflict-duplicate-hint"]')).toBeNull();
    const grid = drawer!.querySelector<HTMLElement>('[data-testid="conflict-comparison-grid"]');
    expect(grid!.textContent).toContain("Remote Edited Title");
    expect(grid!.textContent).toContain("Archived: Yes");
    expect(grid!.textContent).toContain("Archived: No");
    expect(drawer!.textContent).toContain(
      "Document was updated on the server before your metadata or triage change synced",
    );

    const buttons = Array.from(drawer!.querySelectorAll("button"));
    const labels = buttons.map((b) => b.textContent ?? "");
    expect(labels.some((label) => label.includes("Manual merge"))).toBe(false);
    expect(labels.some((label) => label.includes("Save as duplicate"))).toBe(false);
    const keepBtn = buttons.find((b) => b.textContent?.includes("Keep local"));
    const acceptBtn = buttons.find((b) => b.textContent?.includes("Accept server"));
    expect(keepBtn).toBeDefined();
    expect(acceptBtn).toBeDefined();

    act(() => {
      keepBtn!.click();
      acceptBtn!.click();
    });
    expect(keepLocalCalls).toEqual(["mut_patch_conf_1"]);
    expect(acceptServerCalls).toEqual(["mut_patch_conf_1"]);
  });
});
