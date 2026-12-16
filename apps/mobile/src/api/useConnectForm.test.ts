import { beforeAll, describe, expect, test } from "bun:test";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";

let extractClipboardServerUrl: typeof import("./useConnectForm.ts")["extractClipboardServerUrl"];

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({ extractClipboardServerUrl } = await import("./useConnectForm.ts"));
});

describe("extractClipboardServerUrl", () => {
  test("normalizes valid http(s) clipboard URLs", () => {
    expect(
      extractClipboardServerUrl("https://notes.example.com///", "http://127.0.0.1:3456"),
    ).toBe("https://notes.example.com");
    expect(
      extractClipboardServerUrl("  http://192.168.1.20:3456/  ", "http://127.0.0.1:3456"),
    ).toBe("http://192.168.1.20:3456");
    expect(
      extractClipboardServerUrl("https://notes.example.com/sub/", "http://127.0.0.1:3456"),
    ).toBe("https://notes.example.com/sub");
  });

  test("extracts the first http(s) URL embedded in clipboard text", () => {
    expect(
      extractClipboardServerUrl(
        "Inkade server: https://notes.example.com/app/.",
        "http://127.0.0.1:3456",
      ),
    ).toBe("https://notes.example.com/app");
  });

  test("rejects non-http(s) and invalid clipboard text", () => {
    const current = "http://127.0.0.1:3456";
    for (const raw of [
      "",
      "   ",
      "not a url",
      "ftp://notes.example.com",
      "javascript:alert(1)",
      "mailto:ops@example.com",
      "https://",
      "http://[invalid",
      "https://notes.example.com:99999",
      "://missing-scheme",
    ]) {
      expect(extractClipboardServerUrl(raw, current)).toBeNull();
    }
  });

  test("rejects URLs identical to currentServerUrl after normalization", () => {
    expect(
      extractClipboardServerUrl("https://notes.example.com/", "https://notes.example.com"),
    ).toBeNull();
    expect(
      extractClipboardServerUrl("HTTPS://Notes.Example.com///", "https://notes.example.com"),
    ).toBeNull();
    expect(
      extractClipboardServerUrl("https://notes.example.com/sub/", "https://notes.example.com/sub"),
    ).toBeNull();
    expect(
      extractClipboardServerUrl("http://127.0.0.1:3456", "http://127.0.0.1:3456/"),
    ).toBeNull();
  });

  test("keeps URLs that differ from currentServerUrl by path or host", () => {
    expect(
      extractClipboardServerUrl("https://notes.example.com/other", "https://notes.example.com"),
    ).toBe("https://notes.example.com/other");
    expect(
      extractClipboardServerUrl("https://notes.example.com", "https://other.example.com"),
    ).toBe("https://notes.example.com");
    expect(extractClipboardServerUrl("https://notes.example.com", "")).toBe(
      "https://notes.example.com",
    );
  });
});
