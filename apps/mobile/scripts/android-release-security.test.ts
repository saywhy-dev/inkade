import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import buildAppConfig from "../app.config.ts";
import {
  applyAndroidNetworkSecurityManifest,
  buildNetworkSecurityConfigXml,
  DEFAULT_CLEARTEXT_DOMAINS,
  NETWORK_SECURITY_CONFIG_REF,
  normalizeCleartextDomains,
} from "../plugins/with-android-offline-webview.js";
import { applyAndroidWidgetManifest } from "../plugins/with-android-app-widget.js";
import {
  applyReleaseSigningGradle,
  DEBUG_RELEASE_SIGNING_OPT_IN,
  RELEASE_SIGNING_MARKER,
} from "../plugins/with-android-release-signing.js";
import {
  auditAndroidReleaseSecurity,
  shouldRequireGeneratedAndroid,
} from "./verify-android-release-security.ts";

const createdDirs: string[] = [];

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** Trimmed-down but structurally faithful Expo / React Native `android/app/build.gradle`. */
const RN_BUILD_GRADLE = `apply plugin: "com.android.application"
apply plugin: "com.facebook.react"

def enableProguardInReleaseBuilds = (findProperty("android.enableProguardInReleaseBuilds") ?: false).toBoolean()

android {
    namespace "app.inkade.mobile"
    defaultConfig {
        applicationId "app.inkade.mobile"
        versionCode 1
    }
    signingConfigs {
        debug {
            storeFile file("debug.keystore")
            storePassword "android"
            keyAlias "androiddebugkey"
            keyPassword "android"
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            signingConfig signingConfigs.debug
            shrinkResources false
            minifyEnabled enableProguardInReleaseBuilds
        }
    }
}

dependencies {
    implementation("com.facebook.react:react-android")
}
`;

function extractBlock(contents: string, header: string): string {
  const headerIndex = contents.indexOf(header);
  expect(headerIndex).toBeGreaterThan(-1);
  let depth = 0;
  for (let index = headerIndex; index < contents.length; index += 1) {
    const char = contents[index];
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return contents.slice(headerIndex, index + 1);
    }
  }
  throw new Error(`Unterminated block for ${header}`);
}

describe("with-android-release-signing gradle patch", () => {
  const patched = applyReleaseSigningGradle(RN_BUILD_GRADLE);

  test("removes the default debug-keystore release signing and wires a real upload keystore", () => {
    expect(patched).toContain(RELEASE_SIGNING_MARKER);
    expect(patched).toContain("signingConfigs.inkadeUpload");
    expect(patched).toContain("INKADE_ANDROID_UPLOAD_STORE_FILE");
    expect(patched).toContain("INKADE_ANDROID_UPLOAD_STORE_PASSWORD");
    expect(patched).toContain("INKADE_ANDROID_UPLOAD_KEY_ALIAS");
    expect(patched).toContain("INKADE_ANDROID_UPLOAD_KEY_PASSWORD");
    expect(patched).toContain('project.findProperty(name) ?: System.getenv(name)');
  });

  test("fails closed: the debug keystore is only reachable behind the explicit QA opt-in", () => {
    const releaseBlock = extractBlock(patched, "release {");
    const debugSigningLines = releaseBlock
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line === "signingConfig signingConfigs.debug");

    expect(debugSigningLines).toHaveLength(1);

    const optInIndex = releaseBlock.indexOf("} else if (inkadeAllowDebugReleaseSigning) {");
    const debugSigningIndex = releaseBlock.indexOf("signingConfig signingConfigs.debug");
    const hardFailIndex = releaseBlock.indexOf("throw new GradleException(");

    expect(optInIndex).toBeGreaterThan(-1);
    expect(hardFailIndex).toBeGreaterThan(-1);
    expect(debugSigningIndex).toBeGreaterThan(optInIndex);
    expect(debugSigningIndex).toBeLessThan(hardFailIndex);
    expect(releaseBlock).toContain(DEBUG_RELEASE_SIGNING_OPT_IN);
  });

  test("keeps the debug build type signed with the debug keystore and preserves other release settings", () => {
    const buildTypesBlock = extractBlock(patched, "buildTypes {");
    const debugBlock = extractBlock(buildTypesBlock, "debug {");
    expect(debugBlock).toContain("signingConfig signingConfigs.debug");
    expect(patched).toContain("shrinkResources false");
    expect(patched).toContain("minifyEnabled enableProguardInReleaseBuilds");
  });

  test("allows only strictly debug-only Gradle tasks to skip release signing without debug signing", () => {
    expect(patched).toContain(
      'def inkadeDebugOnlyBuild = !gradle.startParameter.taskNames.isEmpty() && gradle.startParameter.taskNames.every { it.toLowerCase().contains("debug") }',
    );

    const releaseBlock = extractBlock(patched, "release {");
    const debugOnlyBranchIndex = releaseBlock.indexOf("} else if (inkadeDebugOnlyBuild) {");
    const hardFailIndex = releaseBlock.indexOf("throw new GradleException(");
    const optInIndex = releaseBlock.indexOf("} else if (inkadeAllowDebugReleaseSigning) {");

    expect(debugOnlyBranchIndex).toBeGreaterThan(-1);
    expect(debugOnlyBranchIndex).toBeGreaterThan(optInIndex);
    expect(hardFailIndex).toBeGreaterThan(debugOnlyBranchIndex);

    const debugOnlyBranch = releaseBlock.slice(debugOnlyBranchIndex, hardFailIndex);
    expect(debugOnlyBranch).not.toContain("signingConfigs.debug");
    expect(debugOnlyBranch).not.toContain("signingConfig ");
    expect(releaseBlock.indexOf("signingConfig signingConfigs.debug")).toBeGreaterThan(optInIndex);
    expect(releaseBlock.indexOf("signingConfig signingConfigs.debug")).toBeLessThan(
      debugOnlyBranchIndex,
    );
  });

  test("is idempotent across repeated prebuild runs", () => {
    expect(applyReleaseSigningGradle(patched)).toBe(patched);
  });

  test("throws instead of silently shipping when the upstream template changes", () => {
    const withoutReleaseDebugSigning = RN_BUILD_GRADLE.replace(
      "            signingConfig signingConfigs.debug\n            shrinkResources false",
      "            shrinkResources false",
    );
    expect(() => applyReleaseSigningGradle(withoutReleaseDebugSigning)).toThrow(
      /Could not find the default `signingConfig signingConfigs\.debug` line/,
    );
    expect(() => applyReleaseSigningGradle("android {\n}\n")).toThrow(
      /Could not find a `buildTypes \{ \.\.\. \}` block/,
    );
  });
});

describe("with-android-offline-webview network security config", () => {
  test("denies cleartext by default and only allows loopback / emulator aliases", () => {
    const xml = buildNetworkSecurityConfigXml();

    expect(xml).toContain('<base-config cleartextTrafficPermitted="false">');
    expect(xml).toContain('<domain-config cleartextTrafficPermitted="true">');
    for (const domain of DEFAULT_CLEARTEXT_DOMAINS) {
      expect(xml).toContain(`>${domain}</domain>`);
    }
    expect(xml).toContain('<certificates src="system" />');
    expect(xml).not.toContain('cleartextTrafficPermitted="true"/>\n    </base-config>');
  });

  test("injects explicitly configured self-hosted LAN domains with subdomains", () => {
    const xml = buildNetworkSecurityConfigXml({ cleartextDomains: ["Inkade.LAN", "192.168.1.20"] });

    expect(xml).toContain('<domain includeSubdomains="true">inkade.lan</domain>');
    expect(xml).toContain('<domain includeSubdomains="true">192.168.1.20</domain>');
  });

  test("rejects schemes, wildcards, and paths instead of widening cleartext access", () => {
    expect(() => normalizeCleartextDomains(["http://inkade.lan"])).toThrow(/Invalid cleartext domain/);
    expect(() => normalizeCleartextDomains(["*.inkade.lan"])).toThrow(/Invalid cleartext domain/);
    expect(() => normalizeCleartextDomains(["inkade.lan/api"])).toThrow(/Invalid cleartext domain/);
    expect(normalizeCleartextDomains([" localhost ", ""])).toEqual([]);
  });

  test("pins the manifest to the network security config and drops usesCleartextTraffic", () => {
    const application: { $: Record<string, string> } = {
      $: {
        "android:name": ".MainApplication",
        "android:allowBackup": "true",
        "android:usesCleartextTraffic": "true",
        "tools:replace": "android:maxSdkVersion",
      },
    };

    const patchedApplication = applyAndroidNetworkSecurityManifest(application);

    expect(patchedApplication?.$?.["android:usesCleartextTraffic"]).toBeUndefined();
    expect(patchedApplication?.$?.["android:networkSecurityConfig"]).toBe(NETWORK_SECURITY_CONFIG_REF);
    expect(patchedApplication?.$?.["android:allowBackup"]).toBe("false");
    expect(patchedApplication?.$?.["tools:replace"]).toBe(
      "android:maxSdkVersion,android:allowBackup",
    );
    expect(NETWORK_SECURITY_CONFIG_REF).toBe("@xml/network_security_config");
    expect(applyAndroidNetworkSecurityManifest(undefined)).toBeUndefined();
  });

  test("forces allowBackup=false when Expo's default manifest omits the attribute", () => {
    const application: { $: Record<string, string> } = {
      $: { "android:name": ".MainApplication" },
    };
    const patchedApplication = applyAndroidNetworkSecurityManifest(application);
    expect(patchedApplication?.$?.["android:allowBackup"]).toBe("false");
  });
});

describe("verify-android-release-security post-prebuild gate", () => {
  const generatedManifest = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:name=".MainApplication" android:allowBackup="false" android:networkSecurityConfig="@xml/network_security_config">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
        <provider android:name="androidx.core.content.FileProvider" android:exported="false" />
    </application>
</manifest>
`;

  const generatedNetworkSecurityConfig = buildNetworkSecurityConfigXml();

  function createGeneratedAndroidProject(
    name: string,
    overrides: {
      readonly buildGradle?: string;
      readonly manifest?: string;
      readonly networkSecurityConfig?: string | null;
    } = {},
  ): string {
    const root = mkdtempSync(join(tmpdir(), `inkade-android-${name}-`));
    createdDirs.push(root);
    const write = (relativePath: string, contents: string): void => {
      const full = join(root, relativePath);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, contents, "utf8");
    };
    write("app/build.gradle", overrides.buildGradle ?? applyReleaseSigningGradle(RN_BUILD_GRADLE));
    write("app/src/main/AndroidManifest.xml", overrides.manifest ?? generatedManifest);
    const networkSecurityConfig =
      overrides.networkSecurityConfig === undefined
        ? generatedNetworkSecurityConfig
        : overrides.networkSecurityConfig;
    if (networkSecurityConfig !== null) {
      write("app/src/main/res/xml/network_security_config.xml", networkSecurityConfig);
    }
    return root;
  }

  test("passes on a plugin-generated project and skips when no Android project exists", () => {
    const root = createGeneratedAndroidProject("ok");
    expect(auditAndroidReleaseSecurity(root).errors).toEqual([]);

    const missing = auditAndroidReleaseSecurity(join(tmpdir(), "inkade-android-absent"));
    expect(missing.skipped).toBe(true);
    expect(missing.errors).toEqual([]);
  });

  test("fails when the generated project kept the debug release signing", () => {
    const root = createGeneratedAndroidProject("debug-signing", { buildGradle: RN_BUILD_GRADLE });
    const message = auditAndroidReleaseSecurity(root).errors.join("\n");

    expect(message).toContain("@inkade-release-signing");
    expect(message).toContain("fail-closed violation");
  });

  test("fails when the generated manifest keeps global cleartext traffic", () => {
    const root = createGeneratedAndroidProject("cleartext", {
      manifest: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:name=".MainApplication" android:usesCleartextTraffic="true" />
</manifest>
`,
    });
    const message = auditAndroidReleaseSecurity(root).errors.join("\n");

    expect(message).toContain("usesCleartextTraffic");
    expect(message).toContain("networkSecurityConfig");
  });

  test("fails when the network security config allows cleartext or is missing", () => {
    const permissiveRoot = createGeneratedAndroidProject("permissive-xml", {
      networkSecurityConfig: `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="true" />
</network-security-config>
`,
    });
    expect(auditAndroidReleaseSecurity(permissiveRoot).errors.join("\n")).toContain(
      "does not deny cleartext traffic",
    );

    const missingXmlRoot = createGeneratedAndroidProject("missing-xml", {
      networkSecurityConfig: null,
    });
    expect(auditAndroidReleaseSecurity(missingXmlRoot).errors.join("\n")).toContain(
      "Missing generated",
    );
  });

  test("fails when allowBackup is missing/true or non-MainActivity components are exported", () => {
    const allowBackupTrueRoot = createGeneratedAndroidProject("allow-backup-true", {
      manifest: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:name=".MainApplication" android:allowBackup="true" android:networkSecurityConfig="@xml/network_security_config" />
</manifest>
`,
    });
    expect(auditAndroidReleaseSecurity(allowBackupTrueRoot).errors.join("\n")).toContain(
      'android:allowBackup="false"',
    );

    const missingAllowBackupRoot = createGeneratedAndroidProject("missing-allow-backup", {
      manifest: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:name=".MainApplication" android:networkSecurityConfig="@xml/network_security_config" />
</manifest>
`,
    });
    expect(auditAndroidReleaseSecurity(missingAllowBackupRoot).errors.join("\n")).toContain(
      'android:allowBackup="false"',
    );

    const exportedComponentsRoot = createGeneratedAndroidProject("exported-components", {
      manifest: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:name=".MainApplication" android:allowBackup="false" android:networkSecurityConfig="@xml/network_security_config">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter><action android:name="android.intent.action.MAIN" /></intent-filter>
        </activity>
        <activity android:name=".DebugExportedActivity" android:exported="true" />
        <service android:name=".LeakyService" android:exported="true" />
        <provider android:name=".LeakyProvider" android:exported="true" />
        <receiver android:name=".ImplicitReceiver">
            <intent-filter><action android:name="android.intent.action.BOOT_COMPLETED" /></intent-filter>
        </receiver>
    </application>
</manifest>
`,
    });
    const exportedErrors = auditAndroidReleaseSecurity(exportedComponentsRoot).errors.join("\n");
    expect(exportedErrors).toContain(".DebugExportedActivity");
    expect(exportedErrors).toContain(".LeakyService");
    expect(exportedErrors).toContain(".LeakyProvider");
    expect(exportedErrors).toContain(".ImplicitReceiver");
  });

  test("allows only .InkadeTodayWidgetProvider with APPWIDGET_UPDATE and blocks malicious exported receivers", () => {
    const manifestObj = applyAndroidWidgetManifest({
      manifest: {
        $: { "xmlns:android": "http://schemas.android.com/apk/res/android" },
        application: [{ $: { "android:name": ".MainApplication" } }],
      },
    });
    const receivers = manifestObj.manifest?.application?.[0]?.receiver ?? [];
    const receiverXml = receivers
      .map((receiver) => {
        const attrs = Object.entries(receiver.$ ?? {})
          .map(([k, v]) => `${k}="${v}"`)
          .join(" ");
        const filters = (receiver["intent-filter"] ?? [])
          .map((f) => {
            const filterObj = f as { readonly action?: ReadonlyArray<{ readonly $?: Readonly<Record<string, string>> }> };
            const actions = (filterObj.action ?? [])
              .map((a) => `<action android:name="${a.$?.["android:name"] ?? ""}" />`)
              .join("");
            return `<intent-filter>${actions}</intent-filter>`;
          })
          .join("");
        return `<receiver ${attrs}>${filters}</receiver>`;
      })
      .join("\n        ");

    const widgetOkRoot = createGeneratedAndroidProject("widget-ok", {
      manifest: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:name=".MainApplication" android:allowBackup="false" android:networkSecurityConfig="@xml/network_security_config">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter><action android:name="android.intent.action.MAIN" /></intent-filter>
        </activity>
        ${receiverXml}
    </application>
</manifest>
`,
    });
    expect(auditAndroidReleaseSecurity(widgetOkRoot).errors).toEqual([]);

    const maliciousRoot = createGeneratedAndroidProject("widget-evil", {
      manifest: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:name=".MainApplication" android:allowBackup="false" android:networkSecurityConfig="@xml/network_security_config">
        <receiver android:name=".InkadeTodayWidgetProvider" android:exported="true">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
                <action android:name="android.intent.action.BOOT_COMPLETED" />
            </intent-filter>
        </receiver>
        <receiver android:name=".InkadeWidgetActionReceiver" android:exported="true" />
        <receiver android:name=".EvilReceiver" android:exported="true">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
        </receiver>
    </application>
</manifest>
`,
    });
    const maliciousErrors = auditAndroidReleaseSecurity(maliciousRoot).errors.join("\n");
    expect(maliciousErrors).toContain(".InkadeTodayWidgetProvider");
    expect(maliciousErrors).toContain(".InkadeWidgetActionReceiver");
    expect(maliciousErrors).toContain(".EvilReceiver");
  });

  test("L5-P2-10: fails closed on missing android/ when --require-generated or CI=1 unless --allow-skip", () => {
    const absent = join(tmpdir(), "inkade-android-absent-ci");
    expect(shouldRequireGeneratedAndroid([], {})).toBe(false);
    expect(shouldRequireGeneratedAndroid(["--require-generated"], {})).toBe(true);
    expect(shouldRequireGeneratedAndroid([], { CI: "1" })).toBe(true);
    expect(shouldRequireGeneratedAndroid(["--allow-skip"], { CI: "1" })).toBe(false);

    const failClosed = auditAndroidReleaseSecurity(absent, { requireGenerated: true });
    expect(failClosed.skipped).toBe(false);
    expect(failClosed.errors.join("\n")).toContain("Missing generated Android project");
  });

  test("L5-P2-10: strips XML comments, handles single/double quotes, and blocks @bool/ & case-boundary flags", () => {
    const spoofedByCommentRoot = createGeneratedAndroidProject("comment-spoof", {
      manifest: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <!-- <application android:allowBackup="false" android:networkSecurityConfig="@xml/network_security_config"> -->
    <application android:name='.MainApplication' android:allowBackup='@bool/allow_backup' android:usesCleartextTraffic='true' android:networkSecurityConfig='@xml/network_security_config'>
        <activity android:name='.MainActivity' android:exported='TRUE'>
            <intent-filter><action android:name='android.intent.action.MAIN' /></intent-filter>
        </activity>
        <service android:name='.BoolService' android:exported='@bool/export_svc' />
    </application>
</manifest>
`,
    });
    const spoofErrors = auditAndroidReleaseSecurity(spoofedByCommentRoot).errors.join("\n");
    expect(spoofErrors).toContain("@bool/allow_backup");
    expect(spoofErrors).toContain("usesCleartextTraffic");
    expect(spoofErrors).toContain('android:exported="TRUE"');
    expect(spoofErrors).toContain("@bool/export_svc");

    const cleanCommentRoot = createGeneratedAndroidProject("comment-clean", {
      manifest: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <!-- android:usesCleartextTraffic="true" was removed -->
    <application android:name='.MainApplication' android:allowBackup='false' android:networkSecurityConfig='@xml/network_security_config'>
        <activity android:name='.MainActivity' android:exported='true'>
            <intent-filter><action android:name='android.intent.action.MAIN' /></intent-filter>
        </activity>
    </application>
</manifest>
`,
      networkSecurityConfig: `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <!-- <base-config cleartextTrafficPermitted="true" /> -->
    <base-config cleartextTrafficPermitted='false' />
</network-security-config>
`,
    });
    expect(auditAndroidReleaseSecurity(cleanCommentRoot).errors).toEqual([]);
  });

  test("app.config keeps RECORD_AUDIO enabled on expo-image-picker and avoids blockedPermissions", () => {
    const config = buildAppConfig({ config: {} } as never);
    const plugins = config.plugins ?? [];
    const findPluginOptions = (name: string): Record<string, unknown> | undefined => {
      for (const entry of plugins) {
        if (Array.isArray(entry) && entry[0] === name) {
          return (entry[1] ?? undefined) as Record<string, unknown> | undefined;
        }
      }
      return undefined;
    };

    const imagePickerOpts = findPluginOptions("expo-image-picker");
    expect(imagePickerOpts).toBeDefined();
    expect(imagePickerOpts?.cameraPermission).toBe(false);
    expect(imagePickerOpts?.microphonePermission).not.toBe(false);
    expect(typeof imagePickerOpts?.microphonePermission).toBe("string");
    expect((imagePickerOpts?.microphonePermission as string).trim().length).toBeGreaterThan(0);

    const audioOpts = findPluginOptions("expo-audio");
    expect(typeof audioOpts?.microphonePermission).toBe("string");
    expect((audioOpts?.microphonePermission as string).trim().length).toBeGreaterThan(0);

    expect((config.android as { blockedPermissions?: unknown } | undefined)?.blockedPermissions).toBeUndefined();
  });
});
