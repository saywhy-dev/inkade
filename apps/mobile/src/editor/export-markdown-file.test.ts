import { describe, expect, test } from "bun:test";
import {
  exportMarkdownAsLocalFile,
  sanitizeMarkdownFilename,
  shareMarkdownAsText,
  type MarkdownFileSystemLike,
} from "./export-markdown-file.ts";

describe("sanitizeMarkdownFilename", () => {
  test("strips illegal path chars, trims dots/spaces, avoids double .md, and falls back when empty", () => {
    expect(sanitizeMarkdownFilename("Quarterly / Plan: Q4?*<>|.md")).toBe("Quarterly Plan Q4.md");
    expect(sanitizeMarkdownFilename("  ..Notes..  ")).toBe("Notes.md");
    expect(sanitizeMarkdownFilename("   ///   ")).toBe("inkade-note.md");
    expect(sanitizeMarkdownFilename("Meeting Notes")).toBe("Meeting Notes.md");
    expect(sanitizeMarkdownFilename(`Ctrl\u007fChar${"a".repeat(72)}.`)).not.toMatch(/\.\.md$/);
    expect(sanitizeMarkdownFilename("Hello\u007fWorld")).toBe("Hello World.md");
  });
});

describe("shareMarkdownAsText", () => {
  test("reports cancelled on dismissedAction or AbortError and never reports fake success", async () => {
    expect(
      await shareMarkdownAsText({
        title: "Doc",
        markdown: "# Hello",
        shareApi: {
          dismissedAction: "dismissedAction",
          share: () => Promise.resolve({ action: "dismissedAction" }),
        },
      }),
    ).toEqual({ status: "cancelled" });

    expect(
      await shareMarkdownAsText({
        title: "Doc",
        markdown: "# Hello",
        shareApi: {
          share: () => {
            const err = new Error("User cancelled share sheet");
            err.name = "AbortError";
            return Promise.reject(err);
          },
        },
      }),
    ).toEqual({ status: "cancelled" });

    expect(
      await shareMarkdownAsText({
        title: "Doc",
        markdown: "# Hello",
        shareApi: null,
      }),
    ).toEqual({ status: "unsupported" });

    const calls: Array<{ readonly message?: string; readonly title?: string }> = [];
    expect(
      await shareMarkdownAsText({
        title: "Doc",
        markdown: "# Hello",
        shareApi: {
          dismissedAction: "dismissedAction",
          share: (content) => {
            calls.push(content);
            return Promise.resolve({ action: "sharedAction" });
          },
        },
      }),
    ).toEqual({ status: "shared" });
    expect(calls).toEqual([{ message: "# Hello", title: "Doc.md" }]);
  });
});

describe("exportMarkdownAsLocalFile", () => {
  function makeMockFs() {
    const written: Array<{ readonly uri: string; readonly content: string | Uint8Array }> = [];
    class MockFile {
      readonly uri: string;
      constructor(...parts: unknown[]) {
        this.uri = parts.map((p) => String(p)).join("/");
      }
      create(): void {
        /* no-op */
      }
      write(content: string | Uint8Array): void {
        written.push({ uri: this.uri, content });
      }
    }
    const fs: MarkdownFileSystemLike = {
      Paths: { document: "file:///docs", cache: "file:///cache" },
      File: MockFile,
    };
    return { fs, written };
  }

  test("writes a real .md file via FileSystem and shares its file URL on iOS, returning cancelled on dismiss", async () => {
    const { fs, written } = makeMockFs();
    const sharedUrls: string[] = [];

    const exported = await exportMarkdownAsLocalFile({
      title: "My / Note",
      markdown: "# Real File",
      platformOs: "ios",
      fileSystemLoader: () => Promise.resolve(fs),
      shareApi: {
        dismissedAction: "dismissedAction",
        share: (content) => {
          if (content.url) sharedUrls.push(content.url);
          return Promise.resolve({ action: "sharedAction" });
        },
      },
    });
    expect(exported).toEqual({
      status: "exported",
      filename: "My Note.md",
      fileUri: "file:///docs/My Note.md",
    });
    expect(written).toEqual([{ uri: "file:///docs/My Note.md", content: "# Real File" }]);
    expect(sharedUrls).toEqual(["file:///docs/My Note.md"]);

    const cancelled = await exportMarkdownAsLocalFile({
      title: "My Note",
      markdown: "# Cancelled",
      platformOs: "ios",
      fileSystemLoader: () => Promise.resolve(fs),
      shareApi: {
        dismissedAction: "dismissedAction",
        share: () => Promise.resolve({ action: "dismissedAction" }),
      },
    });
    expect(cancelled.status).toBe("cancelled");

    // Unsupported platform without SAF or Sharing MUST NOT write orphaned local sandbox files.
    const orphanCheck = makeMockFs();
    const unsupported = await exportMarkdownAsLocalFile({
      title: "No Channel",
      markdown: "# Should Not Orphan",
      platformOs: "android",
      fileSystemLoader: () => Promise.resolve(orphanCheck.fs),
    });
    expect(unsupported).toEqual({ status: "unsupported", filename: "No Channel.md" });
    expect(orphanCheck.written).toHaveLength(0);
  });

  test("uses Android StorageAccessFramework when available and reports cancelled when permission denied", async () => {
    const safWrites: Array<{ readonly uri: string; readonly content: string }> = [];
    let grant = true;
    const fs: MarkdownFileSystemLike = {
      StorageAccessFramework: {
        requestDirectoryPermissionsAsync: () =>
          Promise.resolve({
            granted: grant,
            directoryUri: "content://tree/docs",
          }),
        createFileAsync: (parent, name, mime) => {
          expect(mime).toBe("text/markdown");
          return Promise.resolve(`${parent}/${name}`);
        },
      },
      writeAsStringAsync: (uri, content) => {
        safWrites.push({ uri, content });
        return Promise.resolve();
      },
    };

    const exported = await exportMarkdownAsLocalFile({
      title: "Android Doc",
      markdown: "# SAF",
      platformOs: "android",
      fileSystemLoader: () => Promise.resolve(fs),
    });
    expect(exported).toEqual({
      status: "exported",
      filename: "Android Doc.md",
      fileUri: "content://tree/docs/Android Doc.md",
    });
    expect(safWrites).toEqual([
      { uri: "content://tree/docs/Android Doc.md", content: "# SAF" },
    ]);

    grant = false;
    const denied = await exportMarkdownAsLocalFile({
      title: "Android Doc",
      markdown: "# SAF",
      platformOs: "android",
      fileSystemLoader: () => Promise.resolve(fs),
    });
    expect(denied.status).toBe("cancelled");
  });

  test("returns unsupported instead of faking success when no file export handler exists", async () => {
    const { fs, written } = makeMockFs();
    const result = await exportMarkdownAsLocalFile({
      title: "Unsupported",
      markdown: "# Body",
      platformOs: "android",
      fileSystemLoader: () => Promise.resolve(fs),
      sharingLoader: () => Promise.resolve(null),
    });
    expect(result).toEqual({
      status: "unsupported",
      filename: "Unsupported.md",
    });
    expect(written).toHaveLength(0);
  });

  test("H1: surfaces real disk/SAF/share I/O failures as status failed instead of unsupported", async () => {
    const origWarn = console.warn;
    console.warn = () => undefined;
    try {
      class FailingCreateFile {
        readonly uri = "file:///docs/Fail.md";
        create(): void {
          throw new Error("ENOSPC: disk full");
        }
        write(): void {
          throw new Error("unreachable");
        }
      }
      const diskFullResult = await exportMarkdownAsLocalFile({
        title: "Fail",
        markdown: "# Disk full",
        platformOs: "ios",
        fileSystemLoader: () =>
          Promise.resolve({
            Paths: { document: "file:///docs" },
            File: FailingCreateFile,
          }),
        shareApi: { share: () => Promise.resolve({ action: "sharedAction" }) },
      });
      expect(diskFullResult).toEqual({ status: "failed", filename: "Fail.md" });

      const safIoResult = await exportMarkdownAsLocalFile({
        title: "SafFail",
        markdown: "# SAF IO error",
        platformOs: "android",
        fileSystemLoader: () =>
          Promise.resolve({
            StorageAccessFramework: {
              requestDirectoryPermissionsAsync: () =>
                Promise.resolve({ granted: true, directoryUri: "content://tree/docs" }),
              createFileAsync: () => Promise.resolve("content://tree/docs/SafFail.md"),
            },
            writeAsStringAsync: () => Promise.reject(new Error("EIO: write error")),
          }),
      });
      expect(safIoResult).toEqual({ status: "failed", filename: "SafFail.md" });

      const shareIoResult = await shareMarkdownAsText({
        title: "ShareFail",
        markdown: "# Boom",
        shareApi: { share: () => Promise.reject(new Error("EACCES: share sheet crashed")) },
      });
      expect(shareIoResult).toEqual({ status: "failed" });
    } finally {
      console.warn = origWarn;
    }
  });
});
