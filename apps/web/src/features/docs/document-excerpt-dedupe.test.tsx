import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  type SelectionAnchor,
} from "@inkade/core";
import { DEFAULT_TYPOGRAPHY_PREFS } from "@inkade/editor/core";
import { InkadeI18nProvider, useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import type { AuditBatchId, BatchRollbackConflict } from "@inkade/core";
import { useRef, useState } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  useDocumentDetailMutations,
  type DocumentConflictState,
} from "./useDocumentDetailMutations.ts";

describe("document excerpt-to-daily dedupe", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("only appends once when excerpt-to-daily is triggered twice for the same quote", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_dedupe"),
      kind: "outline",
      dailyDate: "2026-12-01",
      title: "2026-12-01",
    });
    let createCalls = 0;
    const client = createTestInkadeClient();
    client.documents.getDaily = () =>
      Promise.resolve({ document: dailyDoc, nodes: [], created: false });
    client.outlineNodes.create = (input) => {
      createCalls += 1;
      return Promise.resolve({
        id: asOutlineNodeId("nod_daily_dedupe"),
        documentId: input.documentId,
        parentNodeId: input.parentNodeId ?? null,
        orderKey: "a0",
        contentMarkdown: input.contentMarkdown,
        contentText: input.contentMarkdown,
        noteMarkdown: "",
        noteText: "",
        checked: null,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
        deletedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      });
    };

    let api!: ReturnType<typeof useDocumentDetailMutations>;
    function Probe() {
      const { t } = useInkadeTranslation();
      const latestDraftRef = useRef("");
      const primaryContentRef = useRef<HTMLDivElement>(null);
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("idle");
      const [, setShowAgentDiff] = useState(false);
      const [, setUndoBatchConflict] = useState<{
        readonly batchId: AuditBatchId;
        readonly conflicts: readonly BatchRollbackConflict[];
      } | null>(null);
      api = useDocumentDetailMutations({
        t,
        documentId: asDocumentId("doc_source_excerpt"),
        doc: makeTestDoc({ id: asDocumentId("doc_source_excerpt") }),
        today: "2026-12-01",
        spaces: [],
        splitDocId: null,
        effectiveTheme: "light",
        typographyPrefs: DEFAULT_TYPOGRAPHY_PREFS,
        latestDraftRef,
        primaryContentRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        setUndoBatchConflict,
      });
      return null;
    }

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      workspaceId: asWorkspaceId("ws_default"),
      scope: { permission: "admin", spaceIds: null, denyHardDelete: false },
    });
    queryClient.setQueryData(inkadeQueryKeys.preferences(), {
      theme: "system",
      layout: { showFormatBar: true },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), []);
    queryClient.setQueryData(
      inkadeQueryKeys.propertySchemas({
        entityType: "document",
        scopeType: "space",
        scopeId: asSpaceId("spc_research"),
      }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);

    const app = await renderWithApp(
      <InkadeI18nProvider locale="en-US">
        <Probe />
      </InkadeI18nProvider>,
      { container: harness.container, client, queryClient },
    );

    try {
      const anchor: SelectionAnchor = { quote: "Deduped excerpt quote" };
      await Promise.all([
        api.handleExcerptToDaily(anchor, "> Deduped excerpt quote ([[Doc#intro]])"),
        api.handleExcerptToDaily(anchor, "> Deduped excerpt quote ([[Doc#intro]])"),
      ]);
      expect(createCalls).toBe(1);
    } finally {
      await app.unmount();
    }
  });

  it("scopes the excerpt dedupe key by source document and workspace identity", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_scope"),
      kind: "outline",
      dailyDate: "2026-12-01",
      title: "2026-12-01",
    });
    let createCalls = 0;
    const client = createTestInkadeClient();
    client.documents.getDaily = () =>
      Promise.resolve({ document: dailyDoc, nodes: [], created: false });
    client.outlineNodes.create = (input) => {
      createCalls += 1;
      return Promise.resolve({
        id: asOutlineNodeId(`nod_daily_scope_${createCalls}`),
        documentId: input.documentId,
        parentNodeId: input.parentNodeId ?? null,
        orderKey: `a${createCalls}`,
        contentMarkdown: input.contentMarkdown,
        contentText: input.contentMarkdown,
        noteMarkdown: "",
        noteText: "",
        checked: null,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
        deletedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      });
    };

    let api!: ReturnType<typeof useDocumentDetailMutations>;
    function Probe({ documentId }: { readonly documentId: ReturnType<typeof asDocumentId> }) {
      const { t } = useInkadeTranslation();
      const latestDraftRef = useRef("");
      const primaryContentRef = useRef<HTMLDivElement>(null);
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("idle");
      const [, setShowAgentDiff] = useState(false);
      const [, setUndoBatchConflict] = useState<{
        readonly batchId: AuditBatchId;
        readonly conflicts: readonly BatchRollbackConflict[];
      } | null>(null);
      api = useDocumentDetailMutations({
        t,
        documentId,
        doc: makeTestDoc({ id: documentId }),
        today: "2026-12-01",
        spaces: [],
        splitDocId: null,
        effectiveTheme: "light",
        typographyPrefs: DEFAULT_TYPOGRAPHY_PREFS,
        latestDraftRef,
        primaryContentRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        setUndoBatchConflict,
      });
      return null;
    }

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      workspaceId: asWorkspaceId("ws_scope_one"),
      scope: { permission: "admin", spaceIds: null, denyHardDelete: false },
    });
    queryClient.setQueryData(inkadeQueryKeys.preferences(), {
      theme: "system",
      layout: { showFormatBar: true },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), []);
    queryClient.setQueryData(
      inkadeQueryKeys.propertySchemas({
        entityType: "document",
        scopeType: "space",
        scopeId: asSpaceId("spc_research"),
      }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);

    const app = await renderWithApp(
      <InkadeI18nProvider locale="en-US">
        <Probe documentId={asDocumentId("doc_source_scope_a")} />
      </InkadeI18nProvider>,
      { container: harness.container, client, queryClient },
    );
    try {
      const anchor: SelectionAnchor = { quote: "Scoped excerpt quote" };
      await api.handleExcerptToDaily(anchor, "> Scoped excerpt quote");
      expect(createCalls).toBe(1);

      await app.rerender(
        <InkadeI18nProvider locale="en-US">
          <Probe documentId={asDocumentId("doc_source_scope_b")} />
        </InkadeI18nProvider>,
      );
      await api.handleExcerptToDaily(anchor, "> Scoped excerpt quote");
      expect(createCalls).toBe(2);

      queryClient.setQueryData(inkadeQueryKeys.whoami(), {
        principalKind: "user",
        workspaceId: asWorkspaceId("ws_scope_two"),
        scope: { permission: "admin", spaceIds: null, denyHardDelete: false },
      });
      await api.handleExcerptToDaily(anchor, "> Scoped excerpt quote");
      expect(createCalls).toBe(3);
    } finally {
      await app.unmount();
    }
  });
});
