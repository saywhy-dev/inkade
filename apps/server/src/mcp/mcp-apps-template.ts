import { escapeHtml } from "@inkade/core";
import { INKADE_EMBED_PROTOCOL } from "@inkade/core/pure";
import { safeJsonForInlineScript } from "../lib/inline-script.ts";
import { MCP_APPS_READY_TIMEOUT_MS, type ShowInkadeViewTarget } from "./mcp-apps-urls.ts";

export interface BuildMcpAppsCardHtmlOptions {
  readonly title: string;
  readonly target: ShowInkadeViewTarget;
  readonly embedUrl: string;
  readonly browserUrl: string;
  readonly expectedOrigin: string;
  readonly expiresAt: string;
  readonly readyTimeoutMs?: number | undefined;
}

/**
 * Generates a self-contained MCP Apps card HTML shell embedding Inkade via `embedTicket`,
 * with `securitypolicyviolation` interception, 10s `inkade.ready` timeout detection,
 * and a graceful fallback panel offering direct browser launch and URL copy.
 */
export function buildMcpAppsCardHtml(options: BuildMcpAppsCardHtmlOptions): string {
  const readyTimeoutMs = options.readyTimeoutMs ?? MCP_APPS_READY_TIMEOUT_MS;
  const safeTitle = escapeHtml(options.title);
  const safeEmbedUrl = escapeHtml(options.embedUrl);
  const safeBrowserUrl = escapeHtml(options.browserUrl);
  const runtimeConfig = safeJsonForInlineScript({
    protocol: INKADE_EMBED_PROTOCOL,
    expectedOrigin: options.expectedOrigin,
    browserUrl: options.browserUrl,
    readyTimeoutMs,
    expiresAt: options.expiresAt,
    target: options.target,
  });

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle} — Inkade</title>
  <style>
    :root {
      color-scheme: light dark;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      min-height: 460px;
      background: #f8fafc;
      color: #0f172a;
    }
    @media (prefers-color-scheme: dark) {
      html, body {
        background: #0b1120;
        color: #e2e8f0;
      }
    }
    .inkade-shell {
      position: relative;
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      min-height: 460px;
      box-sizing: border-box;
    }
    .inkade-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 8px 12px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.28);
      font-size: 12px;
    }
    .inkade-title {
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .inkade-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .inkade-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 10px;
      border-radius: 6px;
      border: 1px solid rgba(148, 163, 184, 0.45);
      background: transparent;
      color: inherit;
      font-size: 12px;
      font-weight: 500;
      text-decoration: none;
      cursor: pointer;
    }
    .inkade-btn-primary {
      background: #2563eb;
      border-color: #2563eb;
      color: #ffffff;
    }
    .inkade-frame {
      flex: 1;
      width: 100%;
      min-height: 410px;
      border: 0;
      display: block;
    }
    .inkade-fallback {
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      text-align: center;
      padding: 24px;
      gap: 12px;
    }
    .inkade-fallback[hidden] {
      display: none;
    }
    .inkade-fallback p {
      margin: 0;
      max-width: 460px;
      font-size: 13px;
      line-height: 1.5;
      opacity: 0.85;
    }
    .inkade-url-box {
      max-width: 100%;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid rgba(148, 163, 184, 0.35);
      background: rgba(148, 163, 184, 0.12);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 11px;
      word-break: break-all;
    }
  </style>
</head>
<body>
  <div class="inkade-shell" data-target="${escapeHtml(options.target)}">
    <header class="inkade-toolbar">
      <span class="inkade-title">${safeTitle}</span>
      <div class="inkade-actions">
        <a class="inkade-btn" href="${safeBrowserUrl}" target="_blank" rel="noopener noreferrer">在浏览器中打开 / Open in Browser</a>
      </div>
    </header>
    <iframe
      id="inkade-app-frame"
      class="inkade-frame"
      src="${safeEmbedUrl}"
      allow="clipboard-write"
      referrerpolicy="no-referrer"
      title="${safeTitle}"
    ></iframe>
    <section id="inkade-fallback" class="inkade-fallback" hidden aria-live="polite">
      <strong>无法在当前内嵌卡片中加载 Inkade（Blocked or Timed Out）</strong>
      <p id="inkade-fallback-reason">宿主安全策略或本地环回限制拦截了内嵌帧，请直接在浏览器中打开或复制页面地址。</p>
      <div class="inkade-url-box">
        <code id="inkade-copy-url">${safeBrowserUrl}</code>
      </div>
      <div class="inkade-actions">
        <a id="inkade-open-browser" class="inkade-btn inkade-btn-primary" href="${safeBrowserUrl}" target="_blank" rel="noopener noreferrer">在浏览器中打开</a>
        <button id="inkade-copy-btn" class="inkade-btn" type="button">复制页面地址</button>
      </div>
      <span id="inkade-copy-feedback" style="font-size:11px;opacity:0.75;"></span>
    </section>
  </div>
  <script>
    (function () {
      const cfg = ${runtimeConfig};
      const frame = document.getElementById("inkade-app-frame");
      const fallback = document.getElementById("inkade-fallback");
      const reasonEl = document.getElementById("inkade-fallback-reason");
      const copyBtn = document.getElementById("inkade-copy-btn");
      const copyFeedback = document.getElementById("inkade-copy-feedback");
      let ready = false;

      function showFallback(kind, detail) {
        if (ready || !fallback || !frame) return;
        frame.hidden = true;
        fallback.hidden = false;
        if (reasonEl) {
          if (kind === "csp_violation") {
            reasonEl.textContent = "检测到宿主内容安全策略拦截（securitypolicyviolation" + (detail ? ": " + detail : "") + "）。请点击下方按钮在浏览器中打开，或复制地址访问。";
          } else if (kind === "ready_timeout") {
            reasonEl.textContent = "等待 Inkade 嵌入握手（inkade.ready）超过 10 秒未响应，可能被宿主禁止访问本地环回网络。";
          } else {
            reasonEl.textContent = "内嵌视图加载受限，请直接在浏览器中打开或复制页面地址。";
          }
        }
      }

      window.addEventListener("securitypolicyviolation", function (event) {
        showFallback("csp_violation", event.violatedDirective || event.effectiveDirective || "");
      });

      window.addEventListener("message", function (event) {
        if (!event || !event.data || typeof event.data !== "object") return;
        if (cfg.expectedOrigin && event.origin && event.origin !== cfg.expectedOrigin) return;
        if (event.data.protocol === cfg.protocol && event.data.type === "inkade.ready") {
          ready = true;
          if (fallback) fallback.hidden = true;
          if (frame) frame.hidden = false;
          clearTimeout(readyTimer);
        }
      });

      if (frame) {
        frame.addEventListener("error", function () {
          showFallback("frame_error");
        });
      }

      const readyTimer = setTimeout(function () {
        if (!ready) {
          showFallback("ready_timeout");
        }
      }, cfg.readyTimeoutMs);

      if (copyBtn) {
        copyBtn.addEventListener("click", function () {
          const onCopied = function () {
            if (copyFeedback) copyFeedback.textContent = "已复制页面地址 / Copied URL";
          };
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(cfg.browserUrl).then(onCopied, function () {
              if (copyFeedback) copyFeedback.textContent = cfg.browserUrl;
            });
          } else {
            if (copyFeedback) copyFeedback.textContent = cfg.browserUrl;
          }
        });
      }
    })();
  </script>
</body>
</html>
`;
}
