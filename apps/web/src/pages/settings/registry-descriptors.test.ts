import { describe, expect, test } from "bun:test";
import { asAttachmentId, asDocumentId, asWorkspaceId, type AttachmentRecord } from "@inkade/core";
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
  DEFAULT_SETTINGS_SECTION,
  resolveSettingsSection,
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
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

  test("resolveSettingsSection retains active E2E alias 'intelligence' and drops unused 'mcp'/'data'", () => {
    expect(resolveSettingsSection("intelligence")).toBe("rag");
    expect(resolveSettingsSection("mcp")).toBe(DEFAULT_SETTINGS_SECTION);
    expect(resolveSettingsSection("data")).toBe(DEFAULT_SETTINGS_SECTION);
  });
});

describe("settings Layer 2A homogeneous preference descriptors & item catalog", () => {
  test("declares all homogeneous appearance and shortcut preferences and auto-derives search catalog", () => {
    const descriptorIds = PREFERENCE_SETTING_DESCRIPTORS.map((descriptor) => descriptor.id);
    expect(descriptorIds).toEqual([
      "follow-system",
      "language",
      "paper-mode",
      "reader-font",
      "reader-font-size",
      "reader-measure",
      "canvas-width",
      "workspace-tabs",
      "shortcuts-motion",
      "hover-peek",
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
    expect(vm.filteredSections.map((section) => section.id)).toContain("rag");
    expect(vm.groupedSections.some((group) => group.group === "intelligence")).toBe(true);
  });
});

describe("buildStorageMetricsSummary", () => {
  test("aggregates total and orphan attachment counts and bytes cleanly", () => {
    const base: Omit<AttachmentRecord, "id" | "documentId" | "byteSize"> = {
      workspaceId: asWorkspaceId("ws_1"),
      sha256: "abc",
      mimeType: "image/png",
      filename: "file.png",
      storageKey: "attachments/file.png",
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    const summary = buildStorageMetricsSummary([
      { ...base, id: asAttachmentId("att_1"), documentId: asDocumentId("doc_1"), byteSize: 1500 },
      { ...base, id: asAttachmentId("att_2"), documentId: null, byteSize: 500 },
      { ...base, id: asAttachmentId("att_3"), documentId: null, byteSize: 250 },
    ]);

    expect(summary).toEqual({
      totalCount: 3,
      totalBytes: 2250,
      orphanCount: 2,
      orphanBytes: 750,
    });
  });
});
