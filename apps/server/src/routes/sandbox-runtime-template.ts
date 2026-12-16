import {
  escapeHtml,
  INKADE_ARTIFACT_CHANNEL,
  type ArtifactSandboxResolvedPayload,
} from "@inkade/core";
import { safeJsonForInlineScript } from "../lib/inline-script.ts";

function buildSandboxBootstrapScript(
  payload: ArtifactSandboxResolvedPayload,
  ticket: string,
): string {
  const bootstrapData = {
    channel: INKADE_ARTIFACT_CHANNEL,
    artifactId: payload.artifactId,
    documentId: payload.documentId,
    title: payload.title,
    ticket,
    appOrigin: payload.appOrigin,
    sameSite: payload.sameSite,
    capabilities: {
      theme: payload.capabilities.theme === true,
      sources: payload.capabilities.sources === true,
      comment: payload.capabilities.comment === true,
    },
    sources: payload.capabilities.sources === true ? payload.sources : [],
  };

  return `<script data-inkade-sandbox-runtime="1">
(function(){
  var cfg = ${safeJsonForInlineScript(bootstrapData)};
  var targetOrigin = cfg.appOrigin || "*";
  var currentTheme = {
    mode: "light",
    paper: "default",
    tokens: {
      bg: "#ffffff",
      fg: "#171717",
      muted: "#6b6f76",
      border: "rgba(0,0,0,0.08)",
      surface: "#f5f5f5",
      accent: "#171717",
      codeBg: "#f8f8f9"
    }
  };
  var themeListeners = [];
  var pendingComments = Object.create(null);
  var reqSeq = 0;

  function applyThemeTokens(themePayload) {
    if (!themePayload || typeof themePayload !== "object") return;
    currentTheme = {
      mode: themePayload.mode === "dark" ? "dark" : "light",
      paper: themePayload.paper === "sepia" ? "sepia" : "default",
      tokens: themePayload.tokens && typeof themePayload.tokens === "object"
        ? Object.assign({}, currentTheme.tokens, themePayload.tokens)
        : currentTheme.tokens
    };
    var root = document.documentElement;
    if (root) {
      root.dataset.inkadeTheme = currentTheme.mode;
      root.dataset.inkadePaper = currentTheme.paper;
      root.style.colorScheme = currentTheme.mode;
      var t = currentTheme.tokens;
      var cssVars = {
        "--inkade-bg": t.bg,
        "--inkade-fg": t.fg,
        "--inkade-muted": t.muted,
        "--inkade-border": t.border,
        "--inkade-surface": t.surface,
        "--inkade-accent": t.accent,
        "--inkade-code-bg": t.codeBg,
        "--bg": t.bg,
        "--fg": t.fg,
        "--muted": t.muted,
        "--border": t.border,
        "--surface": t.surface,
        "--accent": t.accent,
        "--code-bg": t.codeBg
      };
      if (typeof t.accent === "string") {
        root.style.accentColor = t.accent;
      }
      for (var k in cssVars) {
        if (Object.prototype.hasOwnProperty.call(cssVars, k) && typeof cssVars[k] === "string") {
          root.style.setProperty(k, cssVars[k]);
        }
      }
    }
    for (var i = 0; i < themeListeners.length; i++) {
      try { themeListeners[i](currentTheme); } catch (_e) { /* listener errors isolated from sandbox bridge */ }
    }
  }

  window.addEventListener("message", function(event) {
    if (event.origin !== cfg.appOrigin) return;
    var data = event.data;
    if (!data || typeof data !== "object" || data.channel !== cfg.channel) return;
    if (data.artifactId && data.artifactId !== cfg.artifactId) return;
    if (data.type === "theme.sync") {
      applyThemeTokens(data.payload);
    } else if (data.type === "artifact.comment.result" && data.requestId) {
      var pending = pendingComments[data.requestId];
      if (pending) {
        delete pendingComments[data.requestId];
        if (data.ok) {
          pending.resolve(data.payload || { ok: true });
        } else {
          pending.reject(new Error(data.error || "Comment submission failed"));
        }
      }
    }
  });

  function postToHost(type, payload, extra) {
    if (!window.parent || window.parent === window) return;
    var msg = Object.assign(
      {
        channel: cfg.channel,
        artifactId: cfg.artifactId,
        type: type,
        payload: payload
      },
      extra || {}
    );
    window.parent.postMessage(msg, targetOrigin);
  }

  var api = Object.freeze({
    use: function(capability) {
      if (capability === "theme") {
        if (!cfg.capabilities.theme) {
          return Promise.reject(new Error('Capability "theme" is not declared for this artifact.'));
        }
        return Promise.resolve({
          get: function() { return currentTheme; },
          subscribe: function(fn) {
            if (typeof fn === "function") {
              themeListeners.push(fn);
              fn(currentTheme);
            }
            return function() {
              var idx = themeListeners.indexOf(fn);
              if (idx >= 0) themeListeners.splice(idx, 1);
            };
          }
        });
      }
      if (capability === "sources") {
        if (!cfg.capabilities.sources) {
          return Promise.reject(new Error('Capability "sources" is not declared for this artifact.'));
        }
        var snapshot = JSON.parse(JSON.stringify(cfg.sources || []));
        return Promise.resolve({
          sources: snapshot,
          list: function() { return snapshot; }
        });
      }
      if (capability === "comment") {
        if (!cfg.capabilities.comment) {
          return Promise.reject(new Error('Capability "comment" is not declared for this artifact.'));
        }
        if (cfg.sameSite) {
          return Promise.reject(new Error("Comment mutation is disabled in same-site degraded mode."));
        }
        return Promise.resolve({
          submit: function(handoffNoteOrOpts, maybeOpts) {
            var handoffNote = typeof handoffNoteOrOpts === "string"
              ? handoffNoteOrOpts
              : (handoffNoteOrOpts && typeof handoffNoteOrOpts.handoffNote === "string" ? handoffNoteOrOpts.handoffNote : "");
            var authorName = typeof handoffNoteOrOpts === "object" && handoffNoteOrOpts
              ? handoffNoteOrOpts.authorName
              : (maybeOpts && maybeOpts.authorName);
            if (!handoffNote || !handoffNote.trim()) {
              return Promise.reject(new Error("handoffNote is required."));
            }
            var requestId = "req_" + (++reqSeq);
            return new Promise(function(resolve, reject) {
              pendingComments[requestId] = { resolve: resolve, reject: reject };
              postToHost("artifact.comment", {
                handoffNote: handoffNote.trim(),
                authorName: authorName
              }, { requestId: requestId });
            });
          }
        });
      }
      return Promise.reject(new Error("Unknown window.inkade capability: " + String(capability)));
    }
  });

  try {
    Object.defineProperty(window, "inkade", {
      value: api,
      writable: false,
      configurable: false,
      enumerable: true
    });
  } catch (_e) {
    window.inkade = api;
  }

  var resizeTimer = null;
  var lastPostedHeight = 0;
  function measureAndPostHeight() {
    var docEl = document.documentElement;
    var bodyEl = document.body;
    var rawH = Math.max(
      docEl ? docEl.scrollHeight : 0,
      bodyEl ? bodyEl.scrollHeight : 0
    );
    var clamped = Math.max(160, Math.min(1200, Math.ceil(rawH)));
    if (clamped > 0 && Math.abs(clamped - lastPostedHeight) >= 4) {
      lastPostedHeight = clamped;
      postToHost("artifact.height", { heightPx: clamped });
    }
  }

  function scheduleResizeReport() {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(measureAndPostHeight, 120);
  }

  window.addEventListener("DOMContentLoaded", function() {
    postToHost("artifact.ready", {
      artifactId: cfg.artifactId,
      sameSite: cfg.sameSite
    });
    measureAndPostHeight();
    if (typeof ResizeObserver !== "undefined" && document.body) {
      var ro = new ResizeObserver(scheduleResizeReport);
      ro.observe(document.body);
    }
  });

  window.addEventListener("keydown", function(event) {
    if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) {
      postToHost("artifact.escape", {});
    }
  });
})();
</script>`;
}

/**
 * Injects the sandbox host `window.inkade` runtime bridge into an artifact's HTML document.
 */
export function injectInkadeSandboxRuntime(
  payload: ArtifactSandboxResolvedPayload,
  ticket: string,
): string {
  const runtimeScript = buildSandboxBootstrapScript(payload, ticket);
  const rawHtml = payload.htmlSource;
  const headMatch = /<head\b[^>]*>/i.exec(rawHtml);
  if (headMatch) {
    const insertIdx = headMatch.index + headMatch[0].length;
    return `${rawHtml.slice(0, insertIdx)}\n${runtimeScript}\n${rawHtml.slice(insertIdx)}`;
  }

  const htmlTagMatch = /<html\b[^>]*>/i.exec(rawHtml);
  if (htmlTagMatch) {
    const insertIdx = htmlTagMatch.index + htmlTagMatch[0].length;
    return `${rawHtml.slice(0, insertIdx)}\n<head>${runtimeScript}</head>\n${rawHtml.slice(insertIdx)}`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(payload.title)}</title>
  ${runtimeScript}
</head>
<body>
${rawHtml}
</body>
</html>`;
}
