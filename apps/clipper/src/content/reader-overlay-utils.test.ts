import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { computeReadingStats } from "@inkade/core/clipper-lite";
import { JSDOM } from "jsdom";
import { makeSampleArticle } from "../test-helpers/fixtures.ts";
import { printSanitizedReaderArticle, shouldShowReaderDeck } from "./ReaderOverlayUtils.ts";

describe("ReaderOverlayUtils printSanitizedReaderArticle metadata escaping", () => {
  let dom: JSDOM;
  let prevDocument: PropertyDescriptor | undefined;
  let prevWindow: PropertyDescriptor | undefined;

  beforeEach(() => {
    prevDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "https://example.com/",
    });
    // Avoid firing the print timer in jsdom while still capturing doc.write output.
    dom.window.setTimeout = () => 0;
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: dom.window.document,
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: dom.window,
    });
  });

  afterEach(() => {
    if (prevDocument) Object.defineProperty(globalThis, "document", prevDocument);
    else delete (globalThis as { document?: unknown }).document;
    if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
    else delete (globalThis as { window?: unknown }).window;
    dom.window.close();
  });

  test("escapes author, site/domain, and URL before doc.write", () => {
    const article = makeSampleArticle({
      title: `Title </title><script>alert("title")</script>`,
      url: `https://example.com/"><img src=x onerror=alert(1)>`,
      meta: {
        domain: "</div><script>alert(1)</script>",
        author: "<img src=x onerror=alert(2)>",
        site: "</div><script>alert(3)</script>",
      },
    });
    printSanitizedReaderArticle(article, "<p>safe body</p>");
    const iframe = dom.window.document.querySelector("iframe");
    expect(iframe).not.toBeNull();
    const doc = iframe?.contentDocument;
    expect(doc).not.toBeNull();
    expect(doc?.querySelector("script")).toBeNull();
    expect(doc?.querySelector("img")).toBeNull();
    expect(doc?.body.innerHTML).not.toContain("<script>");
    expect(doc?.body.innerHTML).not.toContain("<img src=x");
    expect(doc?.body.innerHTML).toContain("&lt;img src=x onerror=alert(2)&gt;");
    expect(doc?.body.innerHTML).toContain("&lt;/div&gt;&lt;script&gt;alert(3)&lt;/script&gt;");
    expect(doc?.querySelector("h1")?.textContent).toContain("<script>");
  });

  test("suppresses reader deck when meta description duplicates the opening paragraph (EN & ZH)", () => {
    const duplicateEn = makeSampleArticle({
      title: "Web Locks API",
      markdown:
        "The **Web Locks API** allows scripts running in one tab or worker to asynchronously acquire a lock, hold it while work is performed, then release it.",
      meta: {
        domain: "developer.mozilla.org",
        description:
          "The Web Locks API allows scripts running in one tab or worker to asynchronously acquire a lock, hold it while work is performed, then release it.",
      },
    });
    expect(shouldShowReaderDeck(duplicateEn)).toBe(false);

    const duplicateZh = makeSampleArticle({
      title: "Web Locks API",
      markdown:
        "**Web Locks API** 允许在一个标签页或 worker 中运行的脚本异步获取锁，在执行工作时持有锁，最后释放锁。",
      meta: {
        domain: "developer.mozilla.org",
        description:
          "Web Locks API 允许在一个标签页或 worker 中运行的脚本异步获取锁，在执行工作时持有锁，最后释放锁。",
      },
    });
    expect(shouldShowReaderDeck(duplicateZh)).toBe(false);

    const distinctDeck = makeSampleArticle({
      title: "Local-First Sync",
      markdown: "Every replica maintains a separate durable outbox table for pending writes.",
      meta: {
        domain: "example.com",
        description: "Architectural overview of dual-zone offline reconciliation.",
      },
    });
    expect(shouldShowReaderDeck(distinctDeck)).toBe(true);

    const shortDescription = makeSampleArticle({
      title: "Web Locks API",
      markdown: "The API allows scripts to acquire locks across tabs.",
      meta: {
        domain: "example.com",
        description: "API",
      },
    });
    expect(shouldShowReaderDeck(shortDescription)).toBe(true);
  });

  test("computes CJK-aware word counts and reading minutes for Chinese and mixed text", () => {
    const chinese = computeReadingStats("这是一段中文测试内容用来验证阅读字数统计");
    expect(chinese.cjkChars).toBeGreaterThan(10);
    expect(chinese.latinWords).toBe(0);
    expect(chinese.words).toBe(chinese.cjkChars);
    expect(chinese.readingMinutes).toBe(1);

    const mixed = computeReadingStats("Inkade 剪藏 2026 支持 CJK-aware reading stats.");
    expect(mixed.cjkChars).toBe(4);
    expect(mixed.latinWords).toBe(6);
    expect(mixed.words).toBe(mixed.cjkChars + mixed.latinWords);
    expect(mixed.readingMinutes).toBe(1);

    const longChinese = computeReadingStats("中".repeat(600));
    expect(longChinese.words).toBe(600);
    expect(longChinese.readingMinutes).toBe(3);
  });
});
