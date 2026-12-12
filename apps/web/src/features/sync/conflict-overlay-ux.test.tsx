import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, sha256Hex, type Space, type SpaceId } from "@inkade/core";
import type { LocalReplicaStore, OutboxMutationRecord, SyncEngineState } from "@inkade/sync-engine";
import { act, useState } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { useConflictDocumentIdentities } from "./conflict-document-identity.ts";
import { ConflictResolutionDrawer } from "./ConflictResolutionDrawer.tsx";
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
      kind: "document.update_content",
      entityId: asDocumentId(docId),
      baseVersion: 3,
      contentMarkdown: localContent,
      contentSha256: sha256Hex(localContent),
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
      <ConflictResolutionDrawer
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
              data: { id: entityId, title: document.title, kind: "article", spaceId: document.spaceId },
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

    const drawer = document.body.querySelector<HTMLElement>('[data-testid="conflict-resolution-drawer"]');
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
      () => document.body.querySelector('[data-testid="conflict-resolution-drawer"]') === null,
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
      <ConflictResolutionDrawer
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

    const drawer = document.body.querySelector<HTMLElement>('[data-testid="conflict-resolution-drawer"]');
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
});
