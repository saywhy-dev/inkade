import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DOCUMENT_KIND_CAPABILITIES, DOCUMENT_KINDS, TOKEN_PERMISSIONS } from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import {
  DOCUMENT_KIND_UI_REGISTRY,
  getDocumentKindLabel,
  getDocumentKindLabels,
  getPermissionLabel,
  getPermissionLabels,
} from "./document-kind-ui-registry.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("document-kind-ui-registry", () => {
  test("covers all core DocumentKinds and stays aligned with DOCUMENT_KIND_CAPABILITIES", () => {
    expect(Object.keys(DOCUMENT_KIND_UI_REGISTRY).sort()).toEqual([...DOCUMENT_KINDS.values].sort());
    for (const kind of DOCUMENT_KINDS.values) {
      const entry = DOCUMENT_KIND_UI_REGISTRY[kind];
      expect(entry.kind).toBe(kind);
      expect(entry.iconKind).toBe(kind);
      expect(entry.contentEngine).toBe(DOCUMENT_KIND_CAPABILITIES[kind].contentEngine);
      expect(entry.capabilities).toEqual(DOCUMENT_KIND_CAPABILITIES[kind]);
    }
  });

  test("resolves localized short and detailed labels for all document kinds", () => {
    expect(getDocumentKindLabel("outline", t)).toBe("Outline");
    expect(getDocumentKindLabel("article", t)).toBe("Article");
    expect(getDocumentKindLabel("clip", t)).toBe("Clip");

    expect(getDocumentKindLabels(t)).toEqual({
      outline: "Outline",
      article: "Article",
      clip: "Clip",
    });

    expect(getDocumentKindLabels(t, "detailed")).toEqual({
      outline: "outline (Outline)",
      article: "article (Article)",
      clip: "clip (Clip)",
    });
  });

  test("resolves localized labels for all token permissions", () => {
    const labels = getPermissionLabels(t);
    expect(Object.keys(labels).sort()).toEqual([...TOKEN_PERMISSIONS.values].sort());
    for (const permission of TOKEN_PERMISSIONS.values) {
      expect(labels[permission]).toBe(getPermissionLabel(permission, t));
      expect(labels[permission].length).toBeGreaterThan(0);
    }
  });
});
