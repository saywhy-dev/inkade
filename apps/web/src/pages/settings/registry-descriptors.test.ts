import { describe, expect, test } from "bun:test";
import { asAttachmentId, asWorkspaceId, type AttachmentRecord } from "@inkade/core";
import {
  deriveSettingsItemCatalog,
  filterSettingsItems,
  NON_DESCRIPTOR_SETTING_ITEMS,
  PREFERENCE_SETTING_DESCRIPTORS,
  SETTINGS_ITEM_CATALOG,
} from "./descriptors.ts";
import {
  getSettingsSectionEntry,
  GROUP_LABEL_KEYS,
  SETTINGS_SECTION_MAP,
  SETTINGS_SECTION_REGISTRY,
} from "./registry.ts";
import { computeSettingsSearchViewModel } from "./search-view-model.ts";
import { buildStorageMetricsSummary } from "./storage-metrics.ts";
import {
  DEFAULT_WORKSPACE_SECTION,
  resolveSettingsSection,
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from "./types.ts";

describe("settings Layer 1 single section registry", () => {
  test("covers 100% of SETTINGS_SECTIONS in canonical order with O(1) Map lookup", () => {
    expect(SETTINGS_SECTION_REGISTRY.map((entry) => entry.id)).toEqual([...SETTINGS_SECTIONS]);
    expect(SETTINGS_SECTION_MAP.size).toBe(SETTINGS_SECTIONS.length);

    for (const sectionId of SETTINGS_SECTIONS) {
      const entry = SETTINGS_SECTION_MAP.get(sectionId);
      expect(entry).toBeDefined();
      expect(entry?.id).toBe(sectionId);
      expect(SETTINGS_GROUPS.includes(entry!.group)).toBe(true);
      expect(entry?.keywords.length).toBeGreaterThan(0);
      expect(entry?.Icon).toBeDefined();
      expect(typeof entry?.render).toBe("function");
      if (entry) expect(getSettingsSectionEntry(sectionId)).toBe(entry);
    }

    for (const groupId of SETTINGS_GROUPS) {
      expect(GROUP_LABEL_KEYS[groupId]).toBeDefined();
    }
  });

  test("resolveSettingsSection redirects legacy slugs cleanly to canonical dual-track sections", () => {
    expect(resolveSettingsSection("intelligence")).toBe("ai");
    expect(resolveSettingsSection("rag")).toBe("ai");
    expect(resolveSettingsSection("capture")).toBe("capture");
    expect(resolveSettingsSection("clipper")).toBe("capture");
    expect(resolveSettingsSection("rss")).toBe("capture");
    expect(resolveSettingsSection("briefings")).toBe("capture");
    expect(resolveSettingsSection("tokens")).toBe("tokens-scope");
    expect(resolveSettingsSection("scope-rules")).toBe("tokens-scope");
    expect(resolveSettingsSection("backup")).toBe("storage-data");
    expect(resolveSettingsSection("storage")).toBe("storage-data");
    expect(resolveSettingsSection("security")).toBe("security-audit");
    expect(resolveSettingsSection("audit-logs")).toBe("security-audit");
    expect(resolveSettingsSection("shortcuts")).toBe("behavior");
    expect(resolveSettingsSection("unknown")).toBe(DEFAULT_WORKSPACE_SECTION);
  });
});

describe("settings Layer 2A homogeneous preference descriptors & item catalog", () => {
  test("declares all homogeneous personal preference descriptors and auto-derives search catalog", () => {
    const descriptorIds = PREFERENCE_SETTING_DESCRIPTORS.map((descriptor) => descriptor.id);
    expect(descriptorIds).toEqual([
      "language",
      "workspace-tabs",
      "paper-mode",
      "reader-font",
      "reader-font-size",
      "reader-measure",
      "canvas-width",
      "shortcuts-motion",
      "hover-peek",
      "show-ai-shortcuts",
    ]);

    const derived = deriveSettingsItemCatalog(
      PREFERENCE_SETTING_DESCRIPTORS,
      NON_DESCRIPTOR_SETTING_ITEMS,
    );
    expect(derived).toEqual(SETTINGS_ITEM_CATALOG);

    const uniqueIds = new Set(SETTINGS_ITEM_CATALOG.map((item) => item.id));
    expect(uniqueIds.size).toBe(SETTINGS_ITEM_CATALOG.length);

    for (const descriptor of PREFERENCE_SETTING_DESCRIPTORS) {
      expect(uniqueIds.has(descriptor.id)).toBe(true);
    }

    // Previously missing Intelligence settings are indexed
    expect(uniqueIds.has("ai-enable")).toBe(true);
    expect(uniqueIds.has("ai-endpoint")).toBe(true);
    expect(uniqueIds.has("embedding-endpoint")).toBe(true);
  });

  test("indexes every merged-card search anchor with an exact section target", () => {
    const expected: Readonly<Record<string, SettingsSectionId>> = {
      "integrations-mcp": "integrations",
      "integrations-connected-agents": "integrations",
      "integrations-bridge-diagnostics": "integrations",
      "integrations-context-packs": "integrations",
      "integrations-clipper": "capture",
      "integrations-briefings": "capture",
      "integrations-rss": "capture",
      "integrations-webhook": "capture",
      "integrations-audio": "capture",
      "scope-matcher": "tokens-scope",
      "rag-engine": "ai",
      "rag-doc-count": "ai",
      "sync-markdown-mirror": "sync",
      "publishing-share-links": "publishing",
      "security-audit-logs": "security-audit",
      "tags-management": "tags-templates",
    };
    for (const [id, sectionId] of Object.entries(expected)) {
      const item = SETTINGS_ITEM_CATALOG.find((entry) => entry.id === id);
      expect({ id, sectionId: item?.sectionId }).toEqual({ id, sectionId });
      expect(item?.keywords.length).toBeGreaterThan(0);
    }

    expect(filterSettingsItems("webhook").map((item) => item.id)).toContain("integrations-webhook");
    expect(filterSettingsItems("webhook")[0]?.id).toBe("integrations-webhook");
    expect(filterSettingsItems("clipper").map((item) => item.id)).toContain("integrations-clipper");
    expect(filterSettingsItems("mirror").map((item) => item.id)).toContain("sync-markdown-mirror");
    expect(filterSettingsItems("context pack").map((item) => item.id)).toContain("integrations-context-packs");
    expect(filterSettingsItems("match tester").map((item) => item.id)).toContain("scope-matcher");
    expect(filterSettingsItems("vector").map((item) => item.id)).toContain("rag-engine");
    expect(filterSettingsItems("文档规模").map((item) => item.id)).toContain("rag-doc-count");
    expect(filterSettingsItems("标签治理").map((item) => item.id)).toContain("tags-management");

    for (const item of SETTINGS_ITEM_CATALOG) {
      const section = getSettingsSectionEntry(item.sectionId);
      expect(item.labelKey).not.toBe(section.labelKey);
    }
  });

  test("filterSettingsItems matches gateway, endpoint, and sepia queries", () => {
    expect(filterSettingsItems("")).toEqual([]);
    const endpointHits = filterSettingsItems("endpoint").map((item) => item.id);
    expect(endpointHits).toContain("ai-endpoint");
    expect(endpointHits).toContain("embedding-endpoint");
    expect(filterSettingsItems("sepia").map((item) => item.id)).toContain("paper-mode");
  });
});

describe("computeSettingsSearchViewModel", () => {
  test("merges item matches into grouped navigation without duplicates", () => {
    const emptyVm = computeSettingsSearchViewModel({ query: "" });
    expect(emptyVm.matchingItems).toEqual([]);
    expect(emptyVm.filteredSections.length).toBe(SETTINGS_SECTIONS.length);
    expect(emptyVm.groupedSections.length).toBe(SETTINGS_GROUPS.length);

    const vm = computeSettingsSearchViewModel({ query: "api key" });
    expect(vm.matchingItems.some((item) => item.id === "ai-api-key")).toBe(true);
    expect(vm.filteredSections.map((section) => section.id)).toContain("ai");
    expect(vm.groupedSections.some((group) => group.group === "aiIntegrations")).toBe(true);
  });
});

describe("buildStorageMetricsSummary", () => {
  test("aggregates total and orphan attachment counts and bytes cleanly", () => {
    const base: Omit<AttachmentRecord, "id" | "byteSize"> = {
      workspaceId: asWorkspaceId("ws_1"),
      sha256: "abc",
      mimeType: "image/png",
      filename: "file.png",
      storageKey: "attachments/file.png",
      createdAt: "2026-12-01T00:00:00.000Z",
      extractedText: null,
      extractionStatus: "none",
      uploadedByActorKey: null,
      draftLeaseExpiresAt: null,
      deletedAt: null,
    };
    const orphanIds = new Set([asAttachmentId("att_2"), asAttachmentId("att_3")]);
    const summary = buildStorageMetricsSummary(
      [
        { ...base, id: asAttachmentId("att_1"), byteSize: 1500 },
        { ...base, id: asAttachmentId("att_2"), byteSize: 500 },
        { ...base, id: asAttachmentId("att_3"), byteSize: 250 },
      ],
      orphanIds,
    );

    expect(summary).toEqual({
      totalCount: 3,
      totalBytes: 2250,
      orphanCount: 2,
      orphanBytes: 750,
    });
  });
});
