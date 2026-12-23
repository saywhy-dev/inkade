import {
  ANTI_HOTLINK_HOST_PERMISSIONS,
  buildManifestCommands,
} from "../src/shared/extension-manifest-meta.ts";
import { DEFAULT_LOCALE, initInkadeI18n, t } from "@inkade/i18n/clipper";

export type ClipperBrowserTarget = "chrome" | "firefox";

/**
 * MV3 command `description` strings are user-visible (extension action tooltip + store listing).
 *
 * They resolve through `@inkade/i18n/clipper` at build time so the manifest carries zero hardcoded
 * zh/en literals. The locale is pinned to `DEFAULT_LOCALE` instead of auto-detection: a build host
 * has no user preference, and `navigator.language` there would make committed manifests depend on
 * the publishing machine.
 */
initInkadeI18n(DEFAULT_LOCALE);

const COMMON_COMMANDS = buildManifestCommands(t);

const SHARED_ICONS = {
  "16": "icons/icon-16.png",
  "32": "icons/icon-32.png",
  "48": "icons/icon-48.png",
  "128": "icons/icon-128.png",
} as const;

export function buildManifestForTarget(
  target: ClipperBrowserTarget,
  version: string,
): Record<string, unknown> {
  const base = {
    manifest_version: 3,
    name: "Inkade Web Clipper",
    version,
    description:
      "Flagship web clipper with site adapters, declarative templates, W3C highlight sync, and Inkade ADE workflows.",
    icons: SHARED_ICONS,
    host_permissions: [...ANTI_HOTLINK_HOST_PERMISSIONS],
    optional_host_permissions: ["http://*/*", "https://*/*"],
    action: {
      default_popup: "popup.html",
      default_title: "Inkade Web Clipper",
      default_icon: {
        "16": "icons/icon-16.png",
        "32": "icons/icon-32.png",
      },
    },
    options_ui: {
      page: "options.html",
      open_in_tab: true,
    },
    content_scripts: [
      {
        matches: ["http://*/*", "https://*/*"],
        js: ["content-loader.js"],
        run_at: "document_idle",
      },
    ],
    commands: COMMON_COMMANDS,
  };

  if (target === "chrome") {
    return {
      ...base,
      permissions: [
        "activeTab",
        "storage",
        "alarms",
        "contextMenus",
        "scripting",
        "sidePanel",
        "declarativeNetRequestWithHostAccess",
      ],
      side_panel: {
        default_path: "sidepanel.html",
      },
      background: {
        service_worker: "background.js",
        type: "module",
      },
    };
  }

  return {
    ...base,
    permissions: [
      "activeTab",
      "storage",
      "alarms",
      "contextMenus",
      "scripting",
      "declarativeNetRequestWithHostAccess",
    ],
    sidebar_action: {
      default_panel: "sidepanel.html",
      default_title: "Inkade Web Clipper",
      default_icon: {
        "16": "icons/icon-16.png",
        "32": "icons/icon-32.png",
      },
    },
    background: {
      scripts: ["background.js"],
      type: "module",
    },
    browser_specific_settings: {
      gecko: {
        id: "clipper@inkade.app",
        strict_min_version: "128.0",
        data_collection_permissions: {
          required: ["none"],
        },
      },
    },
  };
}
