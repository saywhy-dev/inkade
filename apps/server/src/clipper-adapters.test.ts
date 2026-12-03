import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderTemplateVariables } from "@inkade/core";
import { createInkadeClient } from "@inkade/sdk";
import { createInkadeApp, type InkadeAppInstance } from "./app.ts";
import type { DnsResolver, FetchFn } from "./services/clipper-service.ts";

interface ServerHarness {
  readonly baseUrl: string;
  readonly instance: InkadeAppInstance;
  readonly server: ReturnType<typeof Bun.serve>;
  readonly tempDir: string;
}

const harnesses: ServerHarness[] = [];

async function startClipperAdapterServer(options?: {
  clipperResolveDns?: DnsResolver | undefined;
  clipperFetch?: FetchFn | undefined;
}): Promise<ServerHarness> {
  const tempDir = mkdtempSync(join(tmpdir(), "inkade-clipper-adapters-"));
  const instance = createInkadeApp({
    dbPath: join(tempDir, "inkade.db"),
    dataDir: tempDir,
    localAutoAuth: true,
    authSecret: "test-secret-key-for-clipper-adapters-suite-32b",
    clipperResolveDns: options?.clipperResolveDns,
    clipperFetch: options?.clipperFetch,
  });
  await instance.ready;

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: instance.app.fetch,
    idleTimeout: 30,
  });

  const harness: ServerHarness = {
    baseUrl: `http://127.0.0.1:${server.port}`,
    instance,
    server,
    tempDir,
  };
  harnesses.push(harness);
  return harness;
}

afterEach(() => {
  while (harnesses.length > 0) {
    const h = harnesses.pop();
    if (!h) continue;
    void h.server.stop(true);
    h.instance.close();
    rmSync(h.tempDir, { recursive: true, force: true });
  }
});

describe("Server ingest-url builtin 8 site adapters & template variable decoupling", () => {
  test("POST /api/v1/clips/ingest-url extracts WeChat, Zhihu, and Xiaohongshu samples via tier0-site-adapter", async () => {
    const htmlByUrl = new Map<string, string>([
      [
        "https://mp.weixin.qq.com/s?__biz=MzA1&mid=200&idx=1&sn=test",
        `<!doctype html>
        <html>
          <body>
            <h1 id="activity-name">服务端同步剪藏实战</h1>
            <a id="js_name">架构专栏</a>
            <em id="publish_time">2026-12-03</em>
            <div id="js_content">
              <p>核心正文段落，验证 tier0-site-adapter 命中微信适配器。</p>
              <div class="qr_code_pc">扫码关注公众号噪声</div>
            </div>
          </body>
        </html>`,
      ],
      [
        "https://www.zhihu.com/question/12345/answer/67890",
        `<!doctype html>
        <html>
          <body>
            <div class="QuestionAnswer-content">
              <div class="ContentItem">
                <h2 class="ContentItem-title">为什么在服务端复用 SiteAdapter？</h2>
                <span class="AuthorInfo-name">知乎答主</span>
                <div class="RichContent-inner">
                  <p>避免前后端解析分叉，复杂度 <span class="ztext-math" data-tex="O(1)">O(1)</span>。</p>
                  <div class="ContentItem-actions"><button>赞同 128</button></div>
                </div>
              </div>
            </div>
          </body>
        </html>`,
      ],
      [
        "https://www.xiaohongshu.com/explore/note123",
        `<!doctype html>
        <html>
          <body>
            <div id="noteContainer">
              <h1 id="detail-title">极简知识库工作流</h1>
              <div class="author-wrapper"><span class="username">Alice</span></div>
              <div class="bottom-container"><span class="date">2026-12-03</span></div>
              <div id="detail-desc">通过统一核心包同时服务扩展与移动端。</div>
              <a id="hash-tag">#知识管理</a>
              <div class="comments-container"><div class="comment-item">评论区噪声</div></div>
            </div>
          </body>
        </html>`,
      ],
    ]);

    const mockFetch: FetchFn = (input) => {
      const url = typeof input === "string" ? input : input.toString();
      const html = htmlByUrl.get(url);
      if (!html) {
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }
      return Promise.resolve(
        new Response(html, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      );
    };

    const mockDns: DnsResolver = () => Promise.resolve(["93.184.216.34"]);

    const { baseUrl } = await startClipperAdapterServer({
      clipperResolveDns: mockDns,
      clipperFetch: mockFetch,
    });
    const sdk = createInkadeClient({ baseUrl });

    const wechat = await sdk.clips.ingestUrl({
      url: "https://mp.weixin.qq.com/s?__biz=MzA1&mid=200&idx=1&sn=test",
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });
    expect(wechat.document.title).toBe("服务端同步剪藏实战");
    expect(wechat.document.contentMarkdown).toContain("核心正文段落，验证 tier0-site-adapter 命中微信适配器。");
    expect(wechat.document.contentMarkdown).not.toContain("扫码关注公众号噪声");
    expect(wechat.document.sourceMeta?.extractor).toBe("tier0-site-adapter");
    expect(wechat.document.sourceMeta?.siteAdapter).toBe("wechat");

    const zhihu = await sdk.clips.ingestUrl({
      url: "https://www.zhihu.com/question/12345/answer/67890",
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });
    expect(zhihu.document.title).toBe("为什么在服务端复用 SiteAdapter？");
    expect(zhihu.document.contentMarkdown).toContain("$O(1)$");
    expect(zhihu.document.contentMarkdown).not.toContain("赞同 128");
    expect(zhihu.document.sourceMeta?.extractor).toBe("tier0-site-adapter");
    expect(zhihu.document.sourceMeta?.siteAdapter).toBe("zhihu");

    const xhs = await sdk.clips.ingestUrl({
      url: "https://www.xiaohongshu.com/explore/note123",
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });
    expect(xhs.document.title).toBe("极简知识库工作流");
    expect(xhs.document.contentMarkdown).toContain("通过统一核心包同时服务扩展与移动端。");
    expect(xhs.document.contentMarkdown).toContain("#知识管理");
    expect(xhs.document.contentMarkdown).not.toContain("评论区噪声");
    expect(xhs.document.sourceMeta?.extractor).toBe("tier0-site-adapter");
    expect(xhs.document.sourceMeta?.siteAdapter).toBe("xiaohongshu");
  });

  test("renderTemplateVariables from @inkade/core handles flat and dotted template placeholders cleanly", () => {
    const out = renderTemplateVariables(
      "# {{ date }} ({{ weekday }})\nSpace={{ space }} Missing={{ unknown }} Meta={{ meta.author }}",
      {
        date: "2026-12-03",
        weekday: "Thursday",
        space: "Daily",
      },
    );
    expect(out).toBe("# 2026-12-03 (Thursday)\nSpace=Daily Missing= Meta=");
  });
});
