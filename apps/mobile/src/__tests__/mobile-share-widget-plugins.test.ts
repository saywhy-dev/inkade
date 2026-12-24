import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  patchMainActivityForStagedShare,
  SHARE_HELPER_COMMENT,
  SHARE_STAGING_DIR_NAME,
} from "../../plugins/with-android-share-intent.js";
import {
  applyAndroidWidgetManifest,
  buildWidgetActionReceiverKotlin,
  buildWidgetInfoXml,
  buildWidgetLayoutXml,
  buildWidgetProviderKotlin,
  WIDGET_ACTION_RECEIVER_NAME,
  WIDGET_PROVIDER_NAME,
} from "../../plugins/with-android-app-widget.js";
import {
  applyIosExtensionTargetsToXcodeProject,
  applyIosMainEntitlements,
  applyIosMainInfoPlist,
  buildIosShareExtensionInfoPlist,
  buildIosShareExtensionSwift,
  buildIosWidgetInfoPlist,
  buildIosWidgetSwift,
  IOS_APP_GROUP_ID,
  IOS_EMBED_EXTENSIONS_PHASE_NAME,
  IOS_SHARE_EXTENSION_NAME,
  IOS_WIDGET_EXTENSION_NAME,
} from "../../plugins/with-ios-share-and-widgets.js";
import {
  auditNativePluginArtifacts,
  NATIVE_TRY_OPTIONAL_ALLOWLIST,
  renderNativePluginArtifacts,
} from "../../scripts/verify-native-plugins.ts";

const requireFromHere = createRequire(import.meta.url);
const expoConfigPluginsPath = requireFromHere.resolve("expo/config-plugins", {
  paths: [join(import.meta.dir, "../..")],
});
const xcodePath = requireFromHere.resolve("xcode", {
  paths: [expoConfigPluginsPath, join(import.meta.dir, "../..")],
});
const xcode = requireFromHere(xcodePath) as {
  project: (path: string) => {
    parseSync: () => void;
    pbxNativeTargetSection: () => Record<string, Record<string, unknown>>;
    pbxXCBuildConfigurationSection: () => Record<string, { buildSettings?: Record<string, unknown> }>;
    pbxXCConfigurationList: () => Record<string, { buildConfigurations?: ReadonlyArray<{ value: string }> }>;
    hash: {
      project: {
        objects: Record<string, Record<string, Record<string, unknown>>>;
      };
    };
  };
};

const LEGACY_V1_MAIN_ACTIVITY = `package app.inkade.mobile

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    normalizeShareIntent(intent)?.let { setIntent(it) }
    super.onCreate(null)
  }

  // @generated inkade-share-intent
  private fun truncateUtf16Safe(raw: String, maxChars: Int): String = raw
  private fun normalizeShareIntent(incoming: Intent?): Intent? = null
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
  }

  override fun getMainComponentName(): String = "main"
}
`;

const SAMPLE_PBXPROJ = `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 54;
	objects = {

/* Begin PBXBuildFile section */
/* End PBXBuildFile section */

/* Begin PBXFileReference section */
		100000000000000000000001 /* App.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = App.app; sourceTree = BUILT_PRODUCTS_DIR; };
/* End PBXFileReference section */

/* Begin PBXFrameworksBuildPhase section */
		100000000000000000000005 /* Frameworks */ = {
			isa = PBXFrameworksBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
		100000000000000000000002 /* App */ = {
			isa = PBXGroup;
			children = (
			);
			name = App;
			path = App;
			sourceTree = "<group>";
		};
		100000000000000000000003 /* Products */ = {
			isa = PBXGroup;
			children = (
				100000000000000000000001 /* App.app */,
			);
			name = Products;
			sourceTree = "<group>";
		};
		100000000000000000000004 = {
			isa = PBXGroup;
			children = (
				100000000000000000000002 /* App */,
				100000000000000000000003 /* Products */,
			);
			sourceTree = "<group>";
		};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
		100000000000000000000011 /* App */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = 100000000000000000000010 /* Build configuration list for PBXNativeTarget "App" */;
			buildPhases = (
				100000000000000000000007 /* Sources */,
				100000000000000000000005 /* Frameworks */,
				100000000000000000000006 /* Resources */,
			);
			buildRules = (
			);
			dependencies = (
			);
			name = App;
			productName = App;
			productReference = 100000000000000000000001 /* App.app */;
			productType = "com.apple.product-type.application";
		};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
		100000000000000000000015 /* Project object */ = {
			isa = PBXProject;
			attributes = {
				LastUpgradeCheck = 1500;
			};
			buildConfigurationList = 100000000000000000000014 /* Build configuration list for PBXProject "App" */;
			compatibilityVersion = "Xcode 14.0";
			developmentRegion = en;
			hasScannedForFamilies = 0;
			knownRegions = (
				en,
				Base,
			);
			mainGroup = 100000000000000000000004;
			productRefGroup = 100000000000000000000003;
			projectDirPath = "";
			projectRoot = "";
			targets = (
				100000000000000000000011 /* App */,
			);
		};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
		100000000000000000000006 /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXResourcesBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
		100000000000000000000007 /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXSourcesBuildPhase section */

/* Begin XCBuildConfiguration section */
		100000000000000000000008 /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				PRODUCT_BUNDLE_IDENTIFIER = "app.inkade.mobile";
				PRODUCT_NAME = "$(TARGET_NAME)";
			};
			name = Debug;
		};
		100000000000000000000009 /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				PRODUCT_BUNDLE_IDENTIFIER = "app.inkade.mobile";
				PRODUCT_NAME = "$(TARGET_NAME)";
			};
			name = Release;
		};
		100000000000000000000012 /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
			};
			name = Debug;
		};
		100000000000000000000013 /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
			};
			name = Release;
		};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
		100000000000000000000010 /* Build configuration list for PBXNativeTarget "App" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				100000000000000000000008 /* Debug */,
				100000000000000000000009 /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
		100000000000000000000014 /* Build configuration list for PBXProject "App" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				100000000000000000000012 /* Debug */,
				100000000000000000000013 /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
/* End XCConfigurationList section */
	};
	rootObject = 100000000000000000000015 /* Project object */;
}
`;

const SAMPLE_MAIN_ACTIVITY = `package app.inkade.mobile

import android.os.Bundle
import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }

  override fun getMainComponentName(): String = "main"
}
`;

describe("mobile share & widget config plugins (S6.1)", () => {
  test("with-android-share-intent stages payloads privately and passes only shareHandle", () => {
    const once = patchMainActivityForStagedShare(SAMPLE_MAIN_ACTIVITY);
    const twice = patchMainActivityForStagedShare(once);
    expect(twice).toBe(once);
    expect(once).toContain(SHARE_HELPER_COMMENT);
    expect(once).toContain(SHARE_STAGING_DIR_NAME);
    expect(once).toContain('appendQueryParameter("shareHandle", handle)');
    expect(once).not.toContain('appendQueryParameter("text",');
    expect(once).not.toContain('appendQueryParameter("url",');
    expect(once).toContain("truncateUtf16Safe");
    expect(once).toContain('streamUri.scheme?.lowercase() != "content"');
    expect(once).toContain("packageName.lowercase()");
    expect(once).toContain("onNewIntent");
    expect(once).toContain("runCatching { contentResolver.getType(streamUri) }.getOrNull()");
    expect(once).toContain("contentResolver.openInputStream(streamUri)");
    expect(once).toContain("_att.");
    expect(once).toContain("10485760L");
    expect(once).toContain("total > maxBytes");
    expect(once).toContain("getCharSequenceExtra(Intent.EXTRA_TEXT)");
    expect(once).toContain("getCharSequenceExtra(Intent.EXTRA_SUBJECT)");
    expect(once).toContain('put("uri", basename)');
    expect(once).not.toContain('put("uri", streamUri.toString())');
    expect(once).toContain("deleteStagedShareEntry");
    expect(once).toContain('child.name.startsWith(handle + "_")');
    expect(once).toContain(".tmp");

    // Migrating a legacy v1 prebuilt MainActivity strips the old block without duplicate declarations.
    const migrated = patchMainActivityForStagedShare(LEGACY_V1_MAIN_ACTIVITY);
    expect(migrated).toContain(SHARE_HELPER_COMMENT);
    expect(migrated.match(/fun normalizeShareIntent\(/g)).toHaveLength(1);
    expect(migrated.match(/fun truncateUtf16Safe\(/g)).toHaveLength(1);
    expect(migrated.match(/override fun onNewIntent\(/g)).toHaveLength(1);
    expect(migrated.match(/normalizeShareIntent\(intent\)\?\.let/g)).toHaveLength(1);
    expect(patchMainActivityForStagedShare(migrated)).toBe(migrated);
  });

  test("with-android-share-intent fails closed when MainActivity template anchors are missing", () => {
    const missingSuper = SAMPLE_MAIN_ACTIVITY.replace("    super.onCreate(null)\n", "");
    expect(() => patchMainActivityForStagedShare(missingSuper)).toThrow(/Missing anchor/);
    const missingComponentName = SAMPLE_MAIN_ACTIVITY.replace(
      "override fun getMainComponentName()",
      "override fun getOtherComponentName()",
    );
    expect(() => patchMainActivityForStagedShare(missingComponentName)).toThrow(/Missing anchor/);
    const missingPackage = SAMPLE_MAIN_ACTIVITY.replace(/^package .*\n/, "");
    expect(() => patchMainActivityForStagedShare(missingPackage)).toThrow(/package/);
  });

  test("with-android-app-widget registers provider/receiver safely and supports lockscreen redaction", () => {
    const manifest = {
      manifest: {
        $: { "xmlns:android": "http://schemas.android.com/apk/res/android" },
        application: [{ $: { "android:name": ".MainApplication" } }],
      },
    };
    const once = applyAndroidWidgetManifest(manifest);
    const twice = applyAndroidWidgetManifest(once);
    const receivers = twice.manifest?.application?.[0]?.receiver ?? [];
    expect(receivers).toHaveLength(2);
    const provider = receivers.find((r) => r.$?.["android:name"] === WIDGET_PROVIDER_NAME);
    const actionReceiver = receivers.find((r) => r.$?.["android:name"] === WIDGET_ACTION_RECEIVER_NAME);
    expect(provider?.$?.["android:exported"]).toBe("true");
    expect(actionReceiver?.$?.["android:exported"]).toBe("false");

    const infoXml = buildWidgetInfoXml();
    const layoutXml = buildWidgetLayoutXml();
    const providerKt = buildWidgetProviderKotlin();
    const receiverKt = buildWidgetActionReceiverKotlin();
    expect(infoXml).toContain("keyguard");
    expect(layoutXml).toContain("inkade_widget_task_4");
    expect(providerKt).toContain("lockscreenRedacted");
    expect(providerKt).toContain("import android.appwidget.AppWidgetProviderInfo");
    expect(providerKt).toContain("AppWidgetManager.OPTION_APPWIDGET_HOST_CATEGORY");
    expect(providerKt).toContain("AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN");
    expect(providerKt).toContain("AppWidgetProviderInfo.WIDGET_CATEGORY_KEYGUARD");
    expect(providerKt).not.toMatch(/AppWidgetManager\.WIDGET_CATEGORY_/);
    for (const match of providerKt.matchAll(/([A-Za-z_][\w.]*)\.WIDGET_CATEGORY_[A-Z_]+/g)) {
      expect(match[1]).toBe("AppWidgetProviderInfo");
    }
    expect(providerKt).toContain('if (hideTitles) "Inkade" else workspaceName');
    expect(providerKt).toContain('task.optString("toggleProof", "").trim()');
    expect(providerKt).toContain("PendingIntent.getActivity(");
    expect(providerKt).not.toContain("PendingIntent.getBroadcast(");
    expect(providerKt).toContain('.appendQueryParameter("proof", toggleProof)');
    expect(providerKt).toContain("views.setOnClickPendingIntent(TASK_VIEW_IDS[i], null)");
    expect(receiverKt).toContain("expectedCompleted");
    expect(receiverKt).toContain("workspaceId");
    expect(receiverKt).toContain('intent.getStringExtra("proof")');
    expect(receiverKt).toContain('.appendQueryParameter("proof", proof)');
  });

  test("with-ios-share-and-widgets configures App Group, Share Extension staging, and privacy-sensitive WidgetKit", () => {
    const entOnce = applyIosMainEntitlements({});
    const entTwice = applyIosMainEntitlements(entOnce);
    expect(entTwice["com.apple.security.application-groups"]).toEqual([IOS_APP_GROUP_ID]);

    const plist = applyIosMainInfoPlist({});
    expect(plist.InkadeAppGroupIdentifier).toBe(IOS_APP_GROUP_ID);
    expect(plist.InkadeShareExtensionEnabled).toBe(true);
    expect(plist.InkadeWidgetKitEnabled).toBe(true);

    const shareSwift = buildIosShareExtensionSwift();
    const sharePlist = buildIosShareExtensionInfoPlist();
    expect(shareSwift).toContain(IOS_APP_GROUP_ID);
    expect(shareSwift).toContain("NSLock()");
    expect(shareSwift).toContain("url.scheme?.lowercased()");
    expect(shareSwift).toContain("UTType.image.identifier");
    expect(shareSwift).toContain('"uri": safeBasename');
    expect(shareSwift).toContain("inkade://capture?shareHandle=");
    expect(shareSwift).toContain(".atomic");
    expect(shareSwift).toContain("guard status == errSecSuccess else");
    expect(shareSwift).toContain("if lastUnit >= 0xD800 && lastUnit <= 0xDBFF");
    expect(shareSwift).toContain("if hasStaged");
    expect(shareSwift).toContain("hasStaged = true");
    expect(shareSwift).toContain("application.open(url, options: [:]) { _ in");
    expect(shareSwift).toContain("asyncAfter(deadline: .now() + 3.0)");
    expect(shareSwift).toContain("self.openHostApp(url: deepLink) {");
    expect(shareSwift).toContain("private let maxAttachmentBytes = 10 * 1024 * 1024");
    expect(shareSwift).toContain("bytes.count <= maxAttachmentBytes");
    expect(shareSwift).toContain("declaredSize > maxAttachmentBytes");
    expect(shareSwift).toContain("pruneStagingDirectory(dir)");
    expect(shareSwift).toContain("removeStagedEntry");
    expect(shareSwift).toContain("stagingTtlSeconds");
    const widgetSwift = buildIosWidgetSwift();
    const widgetPlist = buildIosWidgetInfoPlist();
    expect(sharePlist).toContain("com.apple.share-services");
    for (const plist of [sharePlist, widgetPlist]) {
      expect(plist).toContain("<key>CFBundleIdentifier</key>");
      expect(plist).toContain("<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>");
      expect(plist).toContain("<key>CFBundleShortVersionString</key>");
      expect(plist).toContain("<string>$(MARKETING_VERSION)</string>");
      expect(plist).toContain("<key>CFBundleVersion</key>");
      expect(plist).toContain("<string>$(CURRENT_PROJECT_VERSION)</string>");
      expect(plist).toContain("<key>CFBundlePackageType</key>");
      expect(plist).toContain("<string>XPC!</string>");
      expect(plist).toContain("<key>CFBundleExecutable</key>");
      expect(plist).toContain("<string>$(EXECUTABLE_NAME)</string>");
    }

    expect(widgetSwift).toContain(".privacySensitive()");
    expect(widgetSwift).toContain('hideTitles ? "Inkade"');
    expect(widgetSwift).toContain("expectedCompleted");
    expect(widgetSwift).toContain("workspaceId");
    expect(widgetSwift).toContain("let toggleProof: String?");
    expect(widgetSwift).toContain('URLQueryItem(name: "proof", value: proof)');
    expect(widgetSwift).toContain('^[0-9a-f]{32}$');
    expect(widgetSwift).toContain("} else {");
    expect(widgetPlist).toContain("com.apple.widgetkit-extension");
  });

  test("applyIosExtensionTargetsToXcodeProject preserves pre-existing third-party copy-files phase", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-pbx-third-party-"));
    try {
      const pbxPath = join(dir, "project.pbxproj");
      writeFileSync(pbxPath, SAMPLE_PBXPROJ, "utf8");
      const project = xcode.project(pbxPath);
      project.parseSync();
      const objects = project.hash.project.objects;
      const copyPhases = objects.PBXCopyFilesBuildPhase || {};
      objects.PBXCopyFilesBuildPhase = copyPhases;
      copyPhases["THIRD_PARTY_PHASE_0001"] = {
        isa: "PBXCopyFilesBuildPhase",
        dstSubfolderSpec: 13,
        name: '"Embed Third Party Extension"',
        files: [],
      };
      let mainTarget = null;
      for (const [key, value] of Object.entries(project.pbxNativeTargetSection())) {
        if (key.endsWith("_comment") || !value) continue;
        if (String(value.productType).replace(/^"+|"+$/g, "") === "com.apple.product-type.application") {
          mainTarget = value;
          break;
        }
      }
      expect(mainTarget).not.toBeNull();
      if (!mainTarget) return;
      const phases = mainTarget.buildPhases;
      expect(Array.isArray(phases)).toBe(true);
      if (!Array.isArray(phases)) return;
      phases.push({ value: "THIRD_PARTY_PHASE_0001", comment: "Embed Third Party Extension" });
      applyIosExtensionTargetsToXcodeProject(project, {
        appGroupId: IOS_APP_GROUP_ID,
        bundleIdentifier: "app.inkade.mobile",
      });
      const phaseEntries = Object.entries(copyPhases).filter(([key]) => !key.endsWith("_comment"));
      expect(phaseEntries.some(([key]) => key === "THIRD_PARTY_PHASE_0001")).toBe(true);
      const pluginOwned = phaseEntries.filter(
        ([, phase]) => String(phase.name).replace(/^"+|"+$/g, "") === IOS_EMBED_EXTENSIONS_PHASE_NAME,
      );
      expect(pluginOwned).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("applyIosExtensionTargetsToXcodeProject registers both app_extension targets idempotently", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-pbx-"));
    try {
      const pbxPath = join(dir, "project.pbxproj");
      writeFileSync(pbxPath, SAMPLE_PBXPROJ, "utf8");
      const project = xcode.project(pbxPath);
      project.parseSync();

      applyIosExtensionTargetsToXcodeProject(project, {
        appGroupId: IOS_APP_GROUP_ID,
        bundleIdentifier: "app.inkade.mobile",
      });
      applyIosExtensionTargetsToXcodeProject(project, {
        appGroupId: IOS_APP_GROUP_ID,
        bundleIdentifier: "app.inkade.mobile",
      });

      const targets = Object.entries(project.pbxNativeTargetSection())
        .filter(([k, v]) => !k.endsWith("_comment") && Boolean(v))
        .map(([, v]) => v);
      const extTargets = targets.filter(
        (t) => String(t.productType).replace(/^"+|"+$/g, "") === "com.apple.product-type.app-extension",
      );
      expect(extTargets).toHaveLength(2);

      const names = extTargets.map((t) => String(t.name).replace(/^"+|"+$/g, "")).sort();
      expect(names).toEqual([IOS_SHARE_EXTENSION_NAME, IOS_WIDGET_EXTENSION_NAME].sort());

      const objects = project.hash.project.objects;
      const configs = project.pbxXCBuildConfigurationSection();
      const lists = project.pbxXCConfigurationList();
      for (const ext of extTargets) {
        const name = String(ext.name).replace(/^"+|"+$/g, "");
        const buildPhases = (ext.buildPhases as ReadonlyArray<{ value: string }>) ?? [];
        const hasSources = buildPhases.some((ref) => Boolean(objects.PBXSourcesBuildPhase?.[ref.value]));
        expect(hasSources).toBe(true);

        const cfgList = lists[String(ext.buildConfigurationList)];
        const cfgRefs = cfgList?.buildConfigurations ?? [];
        expect(cfgRefs.length).toBeGreaterThan(0);
        for (const cfgRef of cfgRefs) {
          const settings = configs[cfgRef.value]?.buildSettings ?? {};
          expect(String(settings.CODE_SIGN_ENTITLEMENTS)).toContain(`${name}/${name}.entitlements`);
          expect(String(settings.INFOPLIST_FILE)).toContain(`${name}/Info.plist`);
        }
      }

      const mainTarget = targets.find(
        (t) => String(t.productType).replace(/^"+|"+$/g, "") === "com.apple.product-type.application",
      );
      const mainCopyPhases = ((mainTarget?.buildPhases as ReadonlyArray<{ value: string }>) ?? [])
        .map((ref) => objects.PBXCopyFilesBuildPhase?.[ref.value])
        .filter((phase): phase is Record<string, unknown> => Boolean(phase));
      expect(mainCopyPhases).toHaveLength(1);
      expect(String(mainCopyPhases[0]?.name).replace(/^"+|"+$/g, "")).toBe(
        IOS_EMBED_EXTENSIONS_PHASE_NAME,
      );
      expect(Number(mainCopyPhases[0]?.dstSubfolderSpec)).toBe(13);
      expect((mainCopyPhases[0]?.files as unknown[]) ?? []).toHaveLength(2);
      expect((mainTarget?.dependencies as unknown[]) ?? []).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("with-android-app-widget fails closed when manifest or application anchors are missing", () => {
    expect(() => {
      Reflect.apply(applyAndroidWidgetManifest, undefined, [null]);
    }).toThrow(/Missing required.*<manifest>/);
    expect(() => applyAndroidWidgetManifest({})).toThrow(/Missing required.*<manifest>/);
    expect(() => applyAndroidWidgetManifest({ manifest: {} })).toThrow(
      /Missing required.*<application>/,
    );
    expect(() => applyAndroidWidgetManifest({ manifest: { application: [] } })).toThrow(
      /Missing required.*<application>/,
    );
  });

  test("with-ios-share-and-widgets fails closed when Xcode project structure or main target is missing", () => {
    expect(() => applyIosExtensionTargetsToXcodeProject(null)).toThrow(
      /Invalid Xcode project structure/,
    );
    expect(() => applyIosExtensionTargetsToXcodeProject({})).toThrow(
      /Invalid Xcode project structure/,
    );
    expect(() =>
      applyIosExtensionTargetsToXcodeProject({ hash: { project: { objects: {} } } }),
    ).toThrow(/pbxNativeTargetSection/);
    expect(() =>
      applyIosExtensionTargetsToXcodeProject({
        hash: { project: { objects: {} } },
        pbxNativeTargetSection: () => ({}),
      }),
    ).toThrow(/Missing main iOS application target/);
  });

  test("verify-native-plugins passes on rendered plugin outputs and catches every negative mutation", () => {
    const baseline = renderNativePluginArtifacts();
    const ok = auditNativePluginArtifacts(baseline);
    expect(ok.passed).toBe(true);
    expect(ok.errors).toEqual([]);
    expect(ok.swiftTryOptionalCount).toBe(
      Object.values(NATIVE_TRY_OPTIONAL_ALLOWLIST).reduce(
        (sum, table) => sum + Object.values(table).reduce((s, c) => s + c, 0),
        0,
      ),
    );

    const missingPlistKey = auditNativePluginArtifacts({
      ...baseline,
      iosShareInfoPlist: baseline.iosShareInfoPlist.replace(
        /\s*<key>CFBundleExecutable<\/key>\s*<string>[^<]*<\/string>/,
        "",
      ),
    });
    expect(missingPlistKey.passed).toBe(false);
    expect(missingPlistKey.errors.some((e) => e.includes("CFBundleExecutable"))).toBe(true);

    const missingNsExtension = auditNativePluginArtifacts({
      ...baseline,
      iosWidgetInfoPlist: baseline.iosWidgetInfoPlist.replace(
        /\s*<key>NSExtension<\/key>\s*<dict>[\s\S]*?<\/dict>/,
        "",
      ),
    });
    expect(missingNsExtension.passed).toBe(false);
    expect(missingNsExtension.errors.some((e) => e.includes("NSExtension"))).toBe(true);

    const missingManifestReceiver = auditNativePluginArtifacts({
      ...baseline,
      androidManifest: {
        manifest: {
          $: { "xmlns:android": "http://schemas.android.com/apk/res/android" },
          application: [{ $: { "android:name": ".MainApplication" }, receiver: [] }],
        },
      },
    });
    expect(missingManifestReceiver.passed).toBe(false);
    expect(missingManifestReceiver.errors.some((e) => e.includes(WIDGET_PROVIDER_NAME))).toBe(true);
    expect(missingManifestReceiver.errors.some((e) => e.includes(WIDGET_ACTION_RECEIVER_NAME))).toBe(
      true,
    );

    const unexpandedToken = auditNativePluginArtifacts({
      ...baseline,
      iosWidgetInfoPlist: `${baseline.iosWidgetInfoPlist}\n<!-- \${FOO} -->`,
    });
    expect(unexpandedToken.passed).toBe(false);
    expect(unexpandedToken.errors.some((e) => e.includes("${FOO}"))).toBe(true);

    const undefinedToken = auditNativePluginArtifacts({
      ...baseline,
      androidWidgetProviderKt: `${baseline.androidWidgetProviderKt}\nval broken = "undefined"`,
    });
    expect(undefinedToken.passed).toBe(false);
    expect(undefinedToken.errors.some((e) => e.includes("undefined"))).toBe(true);

    const sqliteStatic = auditNativePluginArtifacts({
      ...baseline,
      iosShareSwift: `${baseline.iosShareSwift}\nlet bad = SQLITE_STATIC`,
    });
    expect(sqliteStatic.passed).toBe(false);
    expect(sqliteStatic.errors.some((e) => e.includes("native-sqlite-static"))).toBe(true);

    const unregisteredTryOptional = auditNativePluginArtifacts({
      ...baseline,
      iosWidgetSwift: `${baseline.iosWidgetSwift}\nlet extra = try? Data(contentsOf: url)`,
    });
    expect(unregisteredTryOptional.passed).toBe(false);
    expect(unregisteredTryOptional.errors.some((e) => e.includes("unregistered bare try?"))).toBe(
      true,
    );

    const duplicateTryOptional = auditNativePluginArtifacts({
      ...baseline,
      iosWidgetSwift: `${baseline.iosWidgetSwift}\n  return try? JSONDecoder().decode(InkadeWidgetSnapshot.self, from: data)`,
    });
    expect(duplicateTryOptional.passed).toBe(false);
    expect(duplicateTryOptional.errors.some((e) => e.includes("exceeds allowlist count"))).toBe(
      true,
    );
  });

  test("verify-native-plugins string-aware parser catches try? and SQLITE_STATIC after URL and /* inside strings", () => {
    const baseline = renderNativePluginArtifacts();

    const urlBeforeTryOptional = auditNativePluginArtifacts({
      ...baseline,
      iosWidgetSwift: `${baseline.iosWidgetSwift}\nlet u = "https://inkade.app/x"; let d = try? Data(contentsOf: u)`,
    });
    expect(urlBeforeTryOptional.passed).toBe(false);
    expect(urlBeforeTryOptional.errors.some((e) => e.includes("unregistered bare try?"))).toBe(
      true,
    );

    const blockStartInString = auditNativePluginArtifacts({
      ...baseline,
      iosShareSwift: `${baseline.iosShareSwift}\nlet s = "a /* b";\nlet bad = try? foo()\nlet sql = SQLITE_STATIC`,
    });
    expect(blockStartInString.passed).toBe(false);
    expect(blockStartInString.errors.some((e) => e.includes("unregistered bare try?"))).toBe(true);
    expect(blockStartInString.errors.some((e) => e.includes("native-sqlite-static"))).toBe(true);

    const tripleQuoteAndEscapes = auditNativePluginArtifacts({
      ...baseline,
      iosShareSwift: [
        baseline.iosShareSwift,
        'let banner = """',
        "/* not a block comment",
        'https://inkade.app/docs "try? ignored()"',
        '"""; let esc = "a \\" /* still string \\\\"; let leak = try? Data(contentsOf: u)',
      ].join("\n"),
    });
    expect(tripleQuoteAndEscapes.passed).toBe(false);
    expect(tripleQuoteAndEscapes.errors.some((e) => e.includes("unregistered bare try?"))).toBe(
      true,
    );

    const benignCommentsAndStrings = auditNativePluginArtifacts({
      ...baseline,
      iosWidgetSwift: [
        baseline.iosWidgetSwift,
        '// let commented = try? Data(contentsOf: u)',
        '/* multi-line\nlet commented2 = try? Data(contentsOf: u)\n*/',
        'let doc = "try? Data(contentsOf: u)"',
      ].join("\n"),
    });
    expect(benignCommentsAndStrings.passed).toBe(true);
  });
});
