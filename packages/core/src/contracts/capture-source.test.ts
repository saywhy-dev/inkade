import { describe, expect, test } from "bun:test";
import { asDocumentId, asProjectId, asSpaceId } from "../ids-pure.ts";
import type { ContractRequestInput } from "./endpoint.ts";
import {
  CAPTURE_ORIGIN_GROUPS,
  CAPTURE_SOURCES,
  CAPTURE_SOURCE_DESCRIPTORS,
  CAPTURE_SOURCE_ORIGIN_GROUP,
  CAPTURE_SOURCES_BY_ORIGIN_GROUP,
  DOCUMENT_HANDOFF_ACTIONS,
  MOBILE_CAPTURE_SOURCES,
  buildCaptureSourceMeta,
  extractCaptureSourceMeta,
  HANDOFF_DOCUMENT_ENDPOINT,
  hasControlledCaptureSourceKeys,
  hasMobileCaptureSource,
  isCaptureOriginGroup,
  isCaptureSource,
  isMobileCaptureSource,
  isSafeCaptureOriginUrl,
  isValidCaptureClient,
  matchesCaptureOriginFilter,
  normalizeControlledSourceMetaRecord,
  resolveCaptureOriginGroup,
  resolveCaptureSourceIntersection,
  resolveCaptureSourcesForGroup,
  validateControlledCaptureSourceMetaRecord,
  type HandoffDocumentInput,
} from "./capture-source.ts";

describe("capture-source Zod-free contracts", () => {
  test("taxonomy descriptors and origin-group mappings are exhaustive and mobile-aware", () => {
    expect(CAPTURE_SOURCES.values.length).toBeGreaterThanOrEqual(MOBILE_CAPTURE_SOURCES.values.length);
    for (const source of CAPTURE_SOURCES.values) {
      const descriptor = CAPTURE_SOURCE_DESCRIPTORS[source];
      expect(descriptor.source).toBe(source);
      expect(descriptor.originGroup).toBe(CAPTURE_SOURCE_ORIGIN_GROUP[source]);
      expect(CAPTURE_SOURCES_BY_ORIGIN_GROUP[descriptor.originGroup]).toContain(source);
      expect(resolveCaptureOriginGroup(source)).toBe(descriptor.originGroup);
      expect(isCaptureSource(source)).toBe(true);
      expect(isMobileCaptureSource(source)).toBe(descriptor.originGroup === "mobile");
    }

    for (const group of CAPTURE_ORIGIN_GROUPS.values) {
      expect(isCaptureOriginGroup(group)).toBe(true);
      expect(resolveCaptureSourcesForGroup(group)).toEqual(CAPTURE_SOURCES_BY_ORIGIN_GROUP[group]);
    }
    expect(isCaptureSource("uncontrolled_source")).toBe(false);
    expect(isMobileCaptureSource("web_clipper")).toBe(false);
    expect(isCaptureOriginGroup("unknown")).toBe(false);
  });

  test("resolves captureSource + captureOriginGroup intersections accurately", () => {
    expect(resolveCaptureSourceIntersection({})).toBeNull();
    expect(resolveCaptureSourceIntersection({ captureSource: "mobile_share" })).toEqual([
      "mobile_share",
    ]);
    expect(
      resolveCaptureSourceIntersection({
        captureSource: "mobile_share",
        captureOriginGroup: "mobile",
      }),
    ).toEqual(["mobile_share"]);
    expect(
      resolveCaptureSourceIntersection({
        captureSource: "web_clipper",
        captureOriginGroup: "mobile",
      }),
    ).toEqual([]);
    expect(resolveCaptureSourceIntersection({ captureOriginGroup: "mobile" })).toEqual(
      MOBILE_CAPTURE_SOURCES.values,
    );
  });

  test("validates safe origin URLs and client identifiers without Zod or throwing", () => {
    expect(isSafeCaptureOriginUrl(" https://inkade.app/share?id=1 ")).toBe(true);
    expect(isSafeCaptureOriginUrl("http://localhost:3000/note")).toBe(true);
    expect(isSafeCaptureOriginUrl("HTTPS://inkade.app/Upper")).toBe(true);
    expect(isSafeCaptureOriginUrl("http://[::1]:3000/path")).toBe(true);
    expect(isSafeCaptureOriginUrl("https://user@inkade.app/path")).toBe(true);
    expect(isSafeCaptureOriginUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeCaptureOriginUrl("data:text/html,<script>")).toBe(false);
    expect(isSafeCaptureOriginUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeCaptureOriginUrl("https://")).toBe(false);
    expect(isSafeCaptureOriginUrl("https:///path")).toBe(false);
    expect(isSafeCaptureOriginUrl("https://user@")).toBe(false);
    expect(isSafeCaptureOriginUrl("https://:8080/path")).toBe(false);
    expect(isSafeCaptureOriginUrl("https://inkade.app:99999")).toBe(false);
    expect(isSafeCaptureOriginUrl("https://inkade.app:abc")).toBe(false);
    expect(isSafeCaptureOriginUrl("https://inkade.app\\evil")).toBe(false);
    expect(isSafeCaptureOriginUrl("https://[::1")).toBe(false);
    expect(isSafeCaptureOriginUrl("https://[notipv6]")).toBe(false);
    expect(isSafeCaptureOriginUrl("https://inkade.app]/path")).toBe(false);
    expect(isSafeCaptureOriginUrl(`https://inkade.app/${"a".repeat(2050)}`)).toBe(false);
    expect(isSafeCaptureOriginUrl(123)).toBe(false);

    // Simulates React Native's Libraries/Blob/URL.js polyfill (no static URL.canParse and permissive constructor)
    const OriginalURL = globalThis.URL;
    class ReactNativeLikeUrl {
      readonly protocol: string;
      readonly hostname: string;
      constructor(rawUrl: string) {
        const proto = /^([a-zA-Z][a-zA-Z\d+\-.]*):/.exec(rawUrl)?.[1] ?? "";
        this.protocol = proto ? `${proto}:` : "";
        const hostMatch = /^https?:\/\/(?:[^@]+@)?([^:/?#]+)/.exec(rawUrl);
        this.hostname = hostMatch?.[1] ?? "";
      }
    }
    globalThis.URL = ReactNativeLikeUrl as unknown as typeof URL;
    try {
      expect("canParse" in globalThis.URL).toBe(false);
      expect(isSafeCaptureOriginUrl("https://inkade.app/share?id=1")).toBe(true);
      expect(isSafeCaptureOriginUrl("HTTPS://inkade.app/Upper")).toBe(true);
      expect(isSafeCaptureOriginUrl("http://[::1]:3000/path")).toBe(true);
      expect(isSafeCaptureOriginUrl("https://")).toBe(false);
      expect(isSafeCaptureOriginUrl("https://user@")).toBe(false);
      expect(isSafeCaptureOriginUrl("https://inkade.app:99999")).toBe(false);
      const validMeta = validateControlledCaptureSourceMetaRecord({
        captureSource: "mobile_share",
        captureOriginUrl: "https://inkade.app/mobile",
      });
      expect(validMeta).toEqual({
        ok: true,
        metadata: { captureSource: "mobile_share", captureOriginUrl: "https://inkade.app/mobile" },
      });
    } finally {
      globalThis.URL = OriginalURL;
    }

    // Also handle environments where global URL constructor throws or is absent
    class ThrowingLegacyUrl {
      constructor() {
        throw new TypeError("Invalid URL");
      }
    }
    globalThis.URL = ThrowingLegacyUrl as unknown as typeof URL;
    try {
      expect(isSafeCaptureOriginUrl("https://inkade.app/throw")).toBe(false);
    } finally {
      globalThis.URL = OriginalURL;
    }
    globalThis.URL = undefined as unknown as typeof URL;
    try {
      expect(isSafeCaptureOriginUrl("https://inkade.app/no-url-global")).toBe(true);
    } finally {
      globalThis.URL = OriginalURL;
    }

    expect(isValidCaptureClient("inkade-mobile/ios")).toBe(true);
    expect(isValidCaptureClient("   ")).toBe(false);
    expect(isValidCaptureClient("bad\u0007client")).toBe(false);
    expect(isValidCaptureClient("x".repeat(121))).toBe(false);
    expect(isValidCaptureClient(null)).toBe(false);
  });

  test("validates, normalizes, builds, extracts, and filters controlled capture metadata", () => {
    expect(hasControlledCaptureSourceKeys(null)).toBe(false);
    expect(hasControlledCaptureSourceKeys({ domain: "inkade.app" })).toBe(false);
    expect(hasControlledCaptureSourceKeys({ captureSource: "mobile_quick" })).toBe(true);

    expect(validateControlledCaptureSourceMetaRecord(null)).toEqual({ ok: true, metadata: null });
    expect(validateControlledCaptureSourceMetaRecord(["bad"])).toEqual({
      ok: false,
      field: "root",
      message: "sourceMeta must be a plain object",
    });
    expect(validateControlledCaptureSourceMetaRecord({ domain: "inkade.app" })).toEqual({
      ok: true,
      metadata: null,
    });
    expect(
      validateControlledCaptureSourceMetaRecord({ captureOriginUrl: "https://inkade.app" }).ok,
    ).toBe(false);
    expect(
      validateControlledCaptureSourceMetaRecord({
        captureSource: "mobile_quick",
        captureOriginUrl: "javascript:alert(1)",
      }),
    ).toMatchObject({ ok: false, field: "captureOriginUrl" });
    expect(
      validateControlledCaptureSourceMetaRecord({
        captureSource: "mobile_quick",
        captureClient: "bad\u0000app",
      }),
    ).toMatchObject({ ok: false, field: "captureClient" });

    const built = buildCaptureSourceMeta(
      {
        captureSource: "mobile_share",
        captureOriginUrl: " https://inkade.app/docs ",
        captureClient: " inkade-mobile/ios ",
      },
      { ingestChannel: "clip", captureOriginUrl: "stale" },
    );
    expect(built).toEqual({
      ingestChannel: "clip",
      captureSource: "mobile_share",
      captureOriginUrl: "https://inkade.app/docs",
      captureClient: "inkade-mobile/ios",
    });

    expect(normalizeControlledSourceMetaRecord(null)).toBeNull();
    expect(() => normalizeControlledSourceMetaRecord({ captureSource: "invalid" })).toThrow();

    expect(
      extractCaptureSourceMeta({ captureSource: "mobile_quick" }, "https://inkade.app/ref"),
    ).toEqual({
      captureSource: "mobile_quick",
      captureOriginUrl: "https://inkade.app/ref",
    });
    expect(hasMobileCaptureSource({ captureSource: "mobile_voice" })).toBe(true);
    expect(hasMobileCaptureSource({ captureSource: "web_clipper" })).toBe(false);

    expect(
      matchesCaptureOriginFilter(built, { captureSource: "mobile_share", captureOriginGroup: "mobile" }),
    ).toBe(true);
    expect(matchesCaptureOriginFilter(built, { captureOriginGroup: "web" })).toBe(false);
    expect(matchesCaptureOriginFilter({ domain: "example.com" }, { captureOriginGroup: "mobile" })).toBe(
      false,
    );
    expect(matchesCaptureOriginFilter(null, {})).toBe(true);
  });

  test("defines Zod-free HANDOFF_DOCUMENT_ENDPOINT descriptor and wire shapes", () => {
    expect(DOCUMENT_HANDOFF_ACTIONS.values).toEqual([
      "move_to_target",
      "convert_to_article",
      "append_to_outline",
    ]);
    expect(HANDOFF_DOCUMENT_ENDPOINT).toEqual({
      method: "POST",
      path: "/api/v1/documents/:id/handoff",
      statuses: [200],
    });
    expect(JSON.stringify(HANDOFF_DOCUMENT_ENDPOINT)).not.toContain("zod");

    const handoffBody: HandoffDocumentInput = {
      action: "move_to_target",
      targetSpaceId: asSpaceId("spc_1"),
      targetProjectId: asProjectId("prj_1"),
      expectedVersion: 2,
    };
    const request: ContractRequestInput<typeof HANDOFF_DOCUMENT_ENDPOINT> = {
      params: { id: asDocumentId("doc_1") },
      body: handoffBody,
    };
    expect(request.body).toEqual(handoffBody);
  });
});
