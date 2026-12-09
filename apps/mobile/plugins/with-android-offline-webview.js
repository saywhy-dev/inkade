const fs = require("node:fs");
const path = require("node:path");
const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require("expo/config-plugins");

const OFFLINE_WEBVIEW_MARKER = "// @generated inkade-offline-webview";
const NETWORK_SECURITY_CONFIG_MARKER = "@generated inkade-android-network-security";
const NETWORK_SECURITY_CONFIG_ATTR = "android:networkSecurityConfig";
const NETWORK_SECURITY_CONFIG_REF = "@xml/network_security_config";
const ALLOW_BACKUP_ATTR = "android:allowBackup";
const TOOLS_REPLACE_ATTR = "tools:replace";
const NETWORK_SECURITY_CONFIG_RELATIVE_PATH = ["app", "src", "main", "res", "xml", "network_security_config.xml"];

/**
 * Loopback / emulator-host aliases that must stay reachable over plain HTTP for local development
 * (`localhost` for WebView-served pages, `10.0.2.2` for the Android emulator host loopback).
 */
const DEFAULT_CLEARTEXT_DOMAINS = ["localhost", "127.0.0.1", "10.0.2.2"];
const CLEARTEXT_DOMAIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._:-]*[A-Za-z0-9])?$/;

/**
 * Normalizes user/plugin-provided cleartext hostnames: trims, lowercases, drops duplicates, and
 * rejects anything that is not a plain DNS name or IP literal (no wildcards, paths, or schemes).
 */
function normalizeCleartextDomains(domains) {
  const seen = new Set(DEFAULT_CLEARTEXT_DOMAINS);
  const extras = [];
  for (const raw of domains ?? []) {
    if (typeof raw !== "string") continue;
    const candidate = raw.trim().toLowerCase();
    if (!candidate) continue;
    if (!CLEARTEXT_DOMAIN_RE.test(candidate)) {
      throw new Error(
        `[with-android-offline-webview] Invalid cleartext domain "${raw}". Use a bare hostname or IP literal (no scheme, path, or wildcard).`,
      );
    }
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    extras.push(candidate);
  }
  return extras;
}

/**
 * Builds `res/xml/network_security_config.xml`: public traffic is HTTPS-only by default and plain
 * HTTP is permitted exclusively for the explicit loopback/emulator aliases and any explicitly
 * injected self-hosted LAN hostnames.
 */
function buildNetworkSecurityConfigXml(options = {}) {
  const extraDomains = normalizeCleartextDomains(options.cleartextDomains);
  const loopbackEntries = DEFAULT_CLEARTEXT_DOMAINS.map(
    (domain) => `        <domain includeSubdomains="false">${domain}</domain>`,
  );
  const extraEntries = extraDomains.map(
    (domain) => `        <domain includeSubdomains="true">${domain}</domain>`,
  );
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- ${NETWORK_SECURITY_CONFIG_MARKER} -->
<network-security-config>
    <base-config cleartextTrafficPermitted="false">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </base-config>
    <domain-config cleartextTrafficPermitted="true">
${[...loopbackEntries, ...extraEntries].join("\n")}
    </domain-config>
</network-security-config>
`;
}

/**
 * Pins the Android manifest to the network security config, removes the blanket
 * `android:usesCleartextTraffic="true"` opt-out, and disables Android Auto Backup so the local
 * SQLite offline database can never be extracted through ADB or cloud backup.
 */
function applyAndroidNetworkSecurityManifest(application) {
  if (!application) return application;
  application.$ = application.$ || {};
  delete application.$["android:usesCleartextTraffic"];
  application.$[NETWORK_SECURITY_CONFIG_ATTR] = NETWORK_SECURITY_CONFIG_REF;
  application.$[ALLOW_BACKUP_ATTR] = "false";
  const toolsReplace = application.$[TOOLS_REPLACE_ATTR];
  if (
    typeof toolsReplace === "string" &&
    !toolsReplace.split(",").some((entry) => entry.trim() === ALLOW_BACKUP_ATTR)
  ) {
    application.$[TOOLS_REPLACE_ATTR] = `${toolsReplace},${ALLOW_BACKUP_ATTR}`;
  }
  return application;
}

function buildOfflineWebViewPackageKotlin(packageName) {
  return `package ${packageName}

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManager
import com.reactnativecommunity.webview.RNCWebViewClient
import com.reactnativecommunity.webview.RNCWebViewManager
import com.reactnativecommunity.webview.RNCWebViewWrapper

/**
 * Wraps react-native-webview's RNCWebViewClient to intercept appassets.androidplatform.net
 * static shell assets and cached /api/v1/attachments/:id/download requests deterministically.
 */
class InkadeOfflineWebViewClient(
  private val assetHandler: InkadeOfflineAssetHandler,
) : RNCWebViewClient() {
  override fun shouldInterceptRequest(
    view: WebView,
    request: WebResourceRequest,
  ): WebResourceResponse? {
    return assetHandler.shouldInterceptRequest(request)
      ?: super.shouldInterceptRequest(view, request)
  }
}

/**
 * Overrides RNCWebView's ViewManager registration in ReactInstance's eagerViewManagerMap so the
 * offline WebViewClient is installed inside addEventEmitters() before any setNewSource / loadUrl.
 */
class InkadeOfflineWebViewManager(
  private val assetHandler: InkadeOfflineAssetHandler,
) : RNCWebViewManager() {
  override fun addEventEmitters(reactContext: ThemedReactContext, view: RNCWebViewWrapper) {
    super.addEventEmitters(reactContext, view)
    view.webView.setWebViewClient(InkadeOfflineWebViewClient(assetHandler))
  }
}

class InkadeOfflineWebViewPackage : ReactPackage {
  @Suppress("OVERRIDE_DEPRECATION")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    emptyList()

  override fun createViewManagers(
    reactContext: ReactApplicationContext,
  ): List<ViewManager<*, *>> {
    val handler = InkadeOfflineAssetHandler.getInstance(reactContext.applicationContext)
    return listOf(InkadeOfflineWebViewManager(handler))
  }
}
`;
}

function applyOfflineWebViewMainApplication(contents, packageName) {
  if (contents.includes(OFFLINE_WEBVIEW_MARKER) || contents.includes("InkadeOfflineWebViewPackage")) {
    return contents;
  }

  let next = contents;
  if (packageName !== "app.inkade.mobile" && !next.includes(`package ${packageName}`)) {
    next = next.replace(/package\s+[^\n]+\n/, (m) => `${m}import app.inkade.mobile.InkadeOfflineWebViewPackage\n`);
  }

  const applyAnchor = /PackageList\(this\)\.packages\.apply\s*\{/;
  if (applyAnchor.test(next)) {
    next = next.replace(
      applyAnchor,
      (match) => `${match}\n          ${OFFLINE_WEBVIEW_MARKER}\n          add(InkadeOfflineWebViewPackage())`,
    );
  }
  return next;
}

/**
 * Installs `InkadeOfflineWebViewPackage` in Android `MainApplication` so `RNCWebView` always mounts
 * with `InkadeOfflineAssetHandler` attached prior to first-frame `loadUrl`.
 */
function resolveCleartextDomains(pluginProps) {
  const configured = pluginProps?.cleartextDomains;
  const envDomains = (process.env.INKADE_ANDROID_CLEARTEXT_DOMAINS || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const list = [...(Array.isArray(configured) ? configured : []), ...envDomains];
  return list;
}

/**
 * Installs the offline WebView asset handler, the fail-closed network security config (HTTPS-only
 * public traffic), and the `InkadeOfflineWebViewPackage` registration during Android prebuild.
 */
function withAndroidOfflineWebView(config, pluginProps) {
  const packageName = config.android?.package || "app.inkade.mobile";
  const cleartextDomains = resolveCleartextDomains(pluginProps);

  config = withDangerousMod(config, [
    "android",
    async (mod) => {
      const packageDir = path.join(
        mod.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "java",
        ...packageName.split("."),
      );
      fs.mkdirSync(packageDir, { recursive: true });
      fs.writeFileSync(
        path.join(packageDir, "InkadeOfflineWebViewPackage.kt"),
        buildOfflineWebViewPackageKotlin(packageName),
        "utf8",
      );
      return mod;
    },
  ]);

  config = withDangerousMod(config, [
    "android",
    async (mod) => {
      const xmlDir = path.join(mod.modRequest.platformProjectRoot, ...NETWORK_SECURITY_CONFIG_RELATIVE_PATH.slice(0, -1));
      fs.mkdirSync(xmlDir, { recursive: true });
      fs.writeFileSync(
        path.join(mod.modRequest.platformProjectRoot, ...NETWORK_SECURITY_CONFIG_RELATIVE_PATH),
        buildNetworkSecurityConfigXml({ cleartextDomains }),
        "utf8",
      );
      return mod;
    },
  ]);

  config = withAndroidManifest(config, (mod) => {
    applyAndroidNetworkSecurityManifest(mod.modResults.manifest.application?.[0]);
    return mod;
  });

  return withMainApplication(config, (mod) => {
    if (mod.modResults.language !== "kt") {
      return mod;
    }
    mod.modResults.contents = applyOfflineWebViewMainApplication(mod.modResults.contents, packageName);
    return mod;
  });
}

module.exports = withAndroidOfflineWebView;
module.exports.buildOfflineWebViewPackageKotlin = buildOfflineWebViewPackageKotlin;
module.exports.buildNetworkSecurityConfigXml = buildNetworkSecurityConfigXml;
module.exports.applyAndroidNetworkSecurityManifest = applyAndroidNetworkSecurityManifest;
module.exports.normalizeCleartextDomains = normalizeCleartextDomains;
module.exports.DEFAULT_CLEARTEXT_DOMAINS = DEFAULT_CLEARTEXT_DOMAINS;
module.exports.NETWORK_SECURITY_CONFIG_REF = NETWORK_SECURITY_CONFIG_REF;
module.exports.ALLOW_BACKUP_ATTR = ALLOW_BACKUP_ATTR;
module.exports.TOOLS_REPLACE_ATTR = TOOLS_REPLACE_ATTR;
module.exports.applyOfflineWebViewMainApplication = applyOfflineWebViewMainApplication;
