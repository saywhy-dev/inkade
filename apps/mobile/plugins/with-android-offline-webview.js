const fs = require("node:fs");
const path = require("node:path");
const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require("expo/config-plugins");

const OFFLINE_WEBVIEW_MARKER = "// @generated inkade-offline-webview";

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
function withAndroidOfflineWebView(config) {
  const packageName = config.android?.package || "app.inkade.mobile";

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

  config = withAndroidManifest(config, (mod) => {
    const application = mod.modResults.manifest.application?.[0];
    if (application) {
      application.$ = application.$ || {};
      // Self-hosted Inkade servers frequently run over HTTP on LAN, Tailscale, or loopback.
      application.$["android:usesCleartextTraffic"] = "true";
    }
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
module.exports.applyOfflineWebViewMainApplication = applyOfflineWebViewMainApplication;
