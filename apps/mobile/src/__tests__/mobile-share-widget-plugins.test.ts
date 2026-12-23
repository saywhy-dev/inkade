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

    // Migrating a legacy v1 prebuilt MainActivity strips the old block without duplicate declarations.
    const migrated = patchMainActivityForStagedShare(LEGACY_V1_MAIN_ACTIVITY);
    expect(migrated).toContain(SHARE_HELPER_COMMENT);
    expect(migrated.match(/fun normalizeShareIntent\(/g)).toHaveLength(1);
    expect(migrated.match(/fun truncateUtf16Safe\(/g)).toHaveLength(1);
    expect(migrated.match(/override fun onNewIntent\(/g)).toHaveLength(1);
    expect(migrated.match(/normalizeShareIntent\(intent\)\?\.let/g)).toHaveLength(1);
    expect(patchMainActivityForStagedShare(migrated)).toBe(migrated);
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
    expect(providerKt).toContain("WIDGET_CATEGORY_KEYGUARD");
    expect(providerKt).toContain('if (hideTitles) "Inkade" else workspaceName');
    expect(receiverKt).toContain("expectedCompleted");
    expect(receiverKt).toContain("workspaceId");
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
    expect(sharePlist).toContain("com.apple.share-services");

    const widgetSwift = buildIosWidgetSwift();
    const widgetPlist = buildIosWidgetInfoPlist();
    expect(widgetSwift).toContain(".privacySensitive()");
    expect(widgetSwift).toContain('hideTitles ? "Inkade"');
    expect(widgetSwift).toContain("expectedCompleted");
    expect(widgetSwift).toContain("workspaceId");
    expect(widgetPlist).toContain("com.apple.widgetkit-extension");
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
});
