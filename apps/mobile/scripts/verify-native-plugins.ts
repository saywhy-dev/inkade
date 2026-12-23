#!/usr/bin/env bun
/**
 * Pure in-memory contract verifier for Inkade's 3 Expo native config plugins
 * (Android App Widget, Android Share Intent, iOS Share Extension & WidgetKit).
 *
 * Reuses `auditNativeFileText` from `scripts/lib/code-hygiene-guards.ts` so native security
 * regexes stay single-sourced across the repository.
 */
import {
  applyAndroidWidgetManifest,
  buildWidgetActionReceiverKotlin,
  buildWidgetInfoXml,
  buildWidgetLayoutXml,
  buildWidgetProviderKotlin,
  WIDGET_ACTION_RECEIVER_NAME,
  WIDGET_PROVIDER_NAME,
  type AndroidWidgetManifestShape,
  type AndroidWidgetReceiverEntry,
} from "../plugins/with-android-app-widget.js";
import { patchMainActivityForStagedShare } from "../plugins/with-android-share-intent.js";
import {
  applyIosMainEntitlements,
  applyIosMainInfoPlist,
  buildExtensionEntitlementsPlist,
  buildIosShareExtensionInfoPlist,
  buildIosShareExtensionSwift,
  buildIosWidgetInfoPlist,
  buildIosWidgetSwift,
  IOS_APP_GROUP_ID,
  IOS_SHARE_EXTENSION_NAME,
  IOS_WIDGET_EXTENSION_NAME,
  type IosEntitlementsMap,
  type IosInfoPlistMap,
} from "../plugins/with-ios-share-and-widgets.js";
import { auditNativeFileText } from "../../../scripts/lib/code-hygiene-guards.ts";

const SAMPLE_MAIN_ACTIVITY_KT = `package app.inkade.mobile

import android.os.Bundle
import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }

  override fun getMainComponentName(): String = "main"
}
`;

const UNEXPANDED_TEMPLATE_RE = /\$\{[^}]*\}/;
const UNDEFINED_PLACEHOLDER_RE = /\bundefined\b/;
const SWIFT_TRY_OPTIONAL_RE = /\btry\?/;

const REQUIRED_IOS_EXTENSION_KEYS = [
  "CFBundleIdentifier",
  "CFBundleExecutable",
  "CFBundlePackageType",
  "CFBundleShortVersionString",
  "CFBundleVersion",
  "NSExtension",
] as const;

const SHARE_SWIFT_PATH = `${IOS_SHARE_EXTENSION_NAME}/ShareViewController.swift`;
const WIDGET_SWIFT_PATH = `${IOS_WIDGET_EXTENSION_NAME}/InkadeTodayWidget.swift`;

/**
 * Explicit, monotonically non-growing allowlist of bare `try?` occurrences in rendered Swift
 * extension sources (keyed by virtual file path -> exact trimmed line -> max allowed count).
 * Removing or hardening a `try?` is always allowed; adding any new or duplicate `try?` fails.
 */
export const NATIVE_TRY_OPTIONAL_ALLOWLIST: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  [SHARE_SWIFT_PATH]: {
    "if let data = try? Data(contentsOf: jsonURL),": 1,
    "let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],": 2,
    "try? FileManager.default.removeItem(at: dir.appendingPathComponent(uri))": 1,
    "if let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) {": 1,
    "try? FileManager.default.removeItem(at: file)": 1,
    "try? FileManager.default.removeItem(at: jsonURL)": 1,
    "guard let data = try? Data(contentsOf: jsonURL),": 1,
    "guard let files = try? fm.contentsOfDirectory(": 1,
    "let modified = (try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast": 1,
    "try? fm.removeItem(at: file)": 2,
    "let declaredSize = (try? fileUrl.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0": 1,
    "fileBytes = try? Data(contentsOf: fileUrl)": 1,
    "try? FileManager.default.removeItem(at: targetFile)": 1,
    "try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)": 1,
    "guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []) else {": 1,
    "try? FileManager.default.removeItem(at: target)": 1,
  },
  [WIDGET_SWIFT_PATH]: {
    "return try? JSONDecoder().decode(InkadeWidgetSnapshot.self, from: data)": 1,
  },
};

export interface NativePluginArtifacts {
  readonly androidManifest: AndroidWidgetManifestShape;
  readonly androidWidgetInfoXml: string;
  readonly androidWidgetLayoutXml: string;
  readonly androidWidgetProviderKt: string;
  readonly androidWidgetActionReceiverKt: string;
  readonly androidMainActivityKt: string;
  readonly iosMainEntitlements: IosEntitlementsMap;
  readonly iosMainInfoPlist: IosInfoPlistMap;
  readonly iosShareEntitlementsPlist: string;
  readonly iosShareInfoPlist: string;
  readonly iosShareSwift: string;
  readonly iosWidgetEntitlementsPlist: string;
  readonly iosWidgetInfoPlist: string;
  readonly iosWidgetSwift: string;
}

export interface NativePluginAuditResult {
  readonly passed: boolean;
  readonly checkedArtifacts: number;
  readonly swiftTryOptionalCount: number;
  readonly errors: readonly string[];
}

export function renderNativePluginArtifacts(): NativePluginArtifacts {
  const androidManifest = applyAndroidWidgetManifest({
    manifest: {
      $: { "xmlns:android": "http://schemas.android.com/apk/res/android" },
      application: [{ $: { "android:name": ".MainApplication" } }],
    },
  });
  return {
    androidManifest,
    androidWidgetInfoXml: buildWidgetInfoXml(),
    androidWidgetLayoutXml: buildWidgetLayoutXml(),
    androidWidgetProviderKt: buildWidgetProviderKotlin(),
    androidWidgetActionReceiverKt: buildWidgetActionReceiverKotlin(),
    androidMainActivityKt: patchMainActivityForStagedShare(SAMPLE_MAIN_ACTIVITY_KT),
    iosMainEntitlements: applyIosMainEntitlements({}),
    iosMainInfoPlist: applyIosMainInfoPlist({}),
    iosShareEntitlementsPlist: buildExtensionEntitlementsPlist(),
    iosShareInfoPlist: buildIosShareExtensionInfoPlist(),
    iosShareSwift: buildIosShareExtensionSwift(),
    iosWidgetEntitlementsPlist: buildExtensionEntitlementsPlist(),
    iosWidgetInfoPlist: buildIosWidgetInfoPlist(),
    iosWidgetSwift: buildIosWidgetSwift(),
  };
}

function stripXmlComments(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->/g, "");
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function checkPlaceholders(label: string, text: string, errors: string[]): void {
  if (UNEXPANDED_TEMPLATE_RE.test(text)) {
    const match = UNEXPANDED_TEMPLATE_RE.exec(text);
    errors.push(`[placeholder] ${label} contains unexpanded template token "${match?.[0] ?? "${...}"}".`);
  }
  if (UNDEFINED_PLACEHOLDER_RE.test(text)) {
    errors.push(`[placeholder] ${label} contains literal "undefined" placeholder.`);
  }
}

function stripSwiftStrings(code: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === "\\" && inString) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += " ";
      continue;
    }
    out += inString ? " " : ch;
  }
  return out;
}

function stripLineAndBlockComments(
  rawLine: string,
  state: { inBlockComment: boolean },
): string {
  let code = rawLine;
  if (state.inBlockComment) {
    const endIdx = code.indexOf("*/");
    if (endIdx < 0) return "";
    code = code.slice(endIdx + 2);
    state.inBlockComment = false;
  }
  const blockStart = code.indexOf("/*");
  if (blockStart >= 0) {
    const blockEnd = code.indexOf("*/", blockStart + 2);
    if (blockEnd < 0) {
      code = code.slice(0, blockStart);
      state.inBlockComment = true;
    } else {
      code = `${code.slice(0, blockStart)} ${code.slice(blockEnd + 2)}`;
    }
  }
  const lineCommentIdx = code.indexOf("//");
  return lineCommentIdx >= 0 ? code.slice(0, lineCommentIdx) : code;
}

function auditSwiftTryOptionalAllowlist(
  relPath: string,
  swiftSource: string,
  errors: string[],
): number {
  const allowed = NATIVE_TRY_OPTIONAL_ALLOWLIST[relPath];
  const counts = new Map<string, number>();
  const state = { inBlockComment: false };
  const lines = swiftSource.split("\n");
  let total = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx];
    if (rawLine === undefined) continue;
    const stripped = stripSwiftStrings(stripLineAndBlockComments(rawLine, state));
    if (!SWIFT_TRY_OPTIONAL_RE.test(stripped)) continue;
    const key = rawLine.trim();
    total += 1;
    const nextCount = (counts.get(key) ?? 0) + 1;
    counts.set(key, nextCount);
    const maxAllowed = allowed ? allowed[key] : undefined;
    if (maxAllowed === undefined) {
      errors.push(`[swift-try-optional] ${relPath}:${idx + 1} has unregistered bare try?: ${key}`);
    } else if (nextCount > maxAllowed) {
      errors.push(
        `[swift-try-optional] ${relPath}:${idx + 1} exceeds allowlist count (${nextCount}/${maxAllowed}): ${key}`,
      );
    }
  }
  return total;
}

function findMatchingDictBlock(xmlFromOpenDict: string): string | null {
  const tagRe = /<\/?dict\b[^>]*>/g;
  let depth = 0;
  let match = tagRe.exec(xmlFromOpenDict);
  while (match !== null) {
    const token = match[0];
    if (token.startsWith("</dict")) {
      depth -= 1;
      if (depth === 0) {
        return xmlFromOpenDict.slice(0, match.index + token.length);
      }
    } else if (!token.endsWith("/>")) {
      depth += 1;
    }
    match = tagRe.exec(xmlFromOpenDict);
  }
  return null;
}

function readPlistKeyValueBlock(plistXml: string, key: string): string | null {
  const keyRe = new RegExp(`<key>${escapeRegExp(key)}</key>\\s*`, "g");
  const match = keyRe.exec(plistXml);
  if (!match) return null;
  const rest = plistXml.slice(match.index + match[0].length);
  const stringMatch = /^<string>([\s\S]*?)<\/string>/.exec(rest);
  if (stringMatch) {
    return stringMatch[1] === undefined ? null : stringMatch[1].trim();
  }
  if (rest.startsWith("<dict>")) {
    return findMatchingDictBlock(rest);
  }
  return null;
}

function auditIosExtensionInfoPlist(
  label: string,
  rawXml: string,
  expectedExtensionPoint: string,
  errors: string[],
): void {
  const xml = stripXmlComments(rawXml);
  for (const key of REQUIRED_IOS_EXTENSION_KEYS) {
    const value = readPlistKeyValueBlock(xml, key);
    if (value === null || value.length === 0) {
      errors.push(`[ios-plist] ${label} is missing non-empty required key "${key}".`);
    }
  }
  const packageType = readPlistKeyValueBlock(xml, "CFBundlePackageType");
  if (packageType !== "XPC!") {
    const shown = packageType === null ? "<missing>" : packageType;
    errors.push(`[ios-plist] ${label} CFBundlePackageType must be "XPC!" (got "${shown}").`);
  }
  const nsExtension = readPlistKeyValueBlock(xml, "NSExtension");
  if (nsExtension) {
    const pointId = readPlistKeyValueBlock(nsExtension, "NSExtensionPointIdentifier");
    if (pointId !== expectedExtensionPoint) {
      const shown = pointId === null ? "<missing>" : pointId;
      errors.push(
        `[ios-plist] ${label} NSExtensionPointIdentifier must be "${expectedExtensionPoint}" (got "${shown}").`,
      );
    }
  }
}

function auditIosMainAndEntitlements(artifacts: NativePluginArtifacts, errors: string[]): void {
  const mainGroups = artifacts.iosMainEntitlements["com.apple.security.application-groups"];
  if (!Array.isArray(mainGroups) || !mainGroups.includes(IOS_APP_GROUP_ID)) {
    errors.push(`[ios-entitlements] main entitlements missing app group "${IOS_APP_GROUP_ID}".`);
  }
  if (artifacts.iosMainInfoPlist.InkadeAppGroupIdentifier !== IOS_APP_GROUP_ID) {
    errors.push(
      `[ios-main-plist] InkadeAppGroupIdentifier must be "${IOS_APP_GROUP_ID}".`,
    );
  }
  if (artifacts.iosMainInfoPlist.InkadeShareExtensionEnabled !== true) {
    errors.push("[ios-main-plist] InkadeShareExtensionEnabled must be true.");
  }
  if (artifacts.iosMainInfoPlist.InkadeWidgetKitEnabled !== true) {
    errors.push("[ios-main-plist] InkadeWidgetKitEnabled must be true.");
  }
  for (const [label, rawXml] of [
    [`${IOS_SHARE_EXTENSION_NAME}.entitlements`, artifacts.iosShareEntitlementsPlist],
    [`${IOS_WIDGET_EXTENSION_NAME}.entitlements`, artifacts.iosWidgetEntitlementsPlist],
  ] as const) {
    const xml = stripXmlComments(rawXml);
    if (!xml.includes("<key>com.apple.security.application-groups</key>")) {
      errors.push(`[ios-entitlements] ${label} missing com.apple.security.application-groups key.`);
    }
    if (!xml.includes(`<string>${IOS_APP_GROUP_ID}</string>`)) {
      errors.push(`[ios-entitlements] ${label} missing app group "${IOS_APP_GROUP_ID}".`);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasWidgetProviderContract(provider: AndroidWidgetReceiverEntry): boolean {
  const filters = Array.isArray(provider["intent-filter"]) ? provider["intent-filter"] : [];
  const hasUpdateAction = filters.some((entry) => {
    if (!isRecord(entry) || !Array.isArray(entry.action)) return false;
    return entry.action.some((actionEntry) => {
      if (!isRecord(actionEntry) || !isRecord(actionEntry.$)) return false;
      return actionEntry.$["android:name"] === "android.appwidget.action.APPWIDGET_UPDATE";
    });
  });
  const metaData = Array.isArray(provider["meta-data"]) ? provider["meta-data"] : [];
  const hasProviderMeta = metaData.some((entry) => {
    if (!isRecord(entry) || !isRecord(entry.$)) return false;
    return (
      entry.$["android:name"] === "android.appwidget.provider" &&
      entry.$["android:resource"] === "@xml/inkade_today_widget_info"
    );
  });
  return hasUpdateAction && hasProviderMeta;
}

function auditAndroidManifestAndXml(artifacts: NativePluginArtifacts, errors: string[]): void {
  const applications = artifacts.androidManifest.manifest?.application;
  const app = Array.isArray(applications) ? applications[0] : undefined;
  const receivers = Array.isArray(app?.receiver) ? app.receiver : [];
  const provider = receivers.find((entry) => entry.$?.["android:name"] === WIDGET_PROVIDER_NAME);
  if (!provider) {
    errors.push(`[android-manifest] missing receiver "${WIDGET_PROVIDER_NAME}".`);
  } else {
    if (provider.$?.["android:exported"] !== "true") {
      errors.push(`[android-manifest] receiver "${WIDGET_PROVIDER_NAME}" must set android:exported="true".`);
    }
    if (!hasWidgetProviderContract(provider)) {
      errors.push(
        `[android-manifest] receiver "${WIDGET_PROVIDER_NAME}" missing APPWIDGET_UPDATE intent-filter or provider meta-data.`,
      );
    }
  }
  const actionReceiver = receivers.find(
    (entry) => entry.$?.["android:name"] === WIDGET_ACTION_RECEIVER_NAME,
  );
  if (!actionReceiver) {
    errors.push(`[android-manifest] missing receiver "${WIDGET_ACTION_RECEIVER_NAME}".`);
  } else if (actionReceiver.$?.["android:exported"] !== "false") {
    errors.push(
      `[android-manifest] receiver "${WIDGET_ACTION_RECEIVER_NAME}" must set android:exported="false".`,
    );
  }
  const infoXml = stripXmlComments(artifacts.androidWidgetInfoXml);
  if (
    !infoXml.includes("<appwidget-provider") ||
    !infoXml.includes('android:initialLayout="@layout/inkade_today_widget"') ||
    !infoXml.includes("keyguard")
  ) {
    errors.push("[android-xml] inkade_today_widget_info.xml missing required appwidget-provider attributes.");
  }
  const layoutXml = stripXmlComments(artifacts.androidWidgetLayoutXml);
  for (const id of ["inkade_widget_root", "inkade_widget_quick_capture", "inkade_widget_task_0", "inkade_widget_task_4"]) {
    if (!layoutXml.includes(`@+id/${id}`)) {
      errors.push(`[android-xml] inkade_today_widget.xml missing required view id "${id}".`);
    }
  }
}

export function auditNativePluginArtifacts(
  artifacts: NativePluginArtifacts,
): NativePluginAuditResult {
  const errors: string[] = [];
  const textEntries: readonly (readonly [string, string])[] = [
    ["AndroidManifest.json", JSON.stringify(artifacts.androidManifest)],
    ["res/xml/inkade_today_widget_info.xml", artifacts.androidWidgetInfoXml],
    ["res/layout/inkade_today_widget.xml", artifacts.androidWidgetLayoutXml],
    ["InkadeTodayWidgetProvider.kt", artifacts.androidWidgetProviderKt],
    ["InkadeWidgetActionReceiver.kt", artifacts.androidWidgetActionReceiverKt],
    ["MainActivity.kt", artifacts.androidMainActivityKt],
    ["iosMainEntitlements.json", JSON.stringify(artifacts.iosMainEntitlements)],
    ["iosMainInfoPlist.json", JSON.stringify(artifacts.iosMainInfoPlist)],
    [`${IOS_SHARE_EXTENSION_NAME}/${IOS_SHARE_EXTENSION_NAME}.entitlements`, artifacts.iosShareEntitlementsPlist],
    [`${IOS_SHARE_EXTENSION_NAME}/Info.plist`, artifacts.iosShareInfoPlist],
    [SHARE_SWIFT_PATH, artifacts.iosShareSwift],
    [`${IOS_WIDGET_EXTENSION_NAME}/${IOS_WIDGET_EXTENSION_NAME}.entitlements`, artifacts.iosWidgetEntitlementsPlist],
    [`${IOS_WIDGET_EXTENSION_NAME}/Info.plist`, artifacts.iosWidgetInfoPlist],
    [WIDGET_SWIFT_PATH, artifacts.iosWidgetSwift],
  ];

  for (const [label, content] of textEntries) {
    checkPlaceholders(label, content, errors);
  }

  for (const [relPath, source] of [
    ["InkadeTodayWidgetProvider.kt", artifacts.androidWidgetProviderKt],
    ["InkadeWidgetActionReceiver.kt", artifacts.androidWidgetActionReceiverKt],
    ["MainActivity.kt", artifacts.androidMainActivityKt],
    [SHARE_SWIFT_PATH, artifacts.iosShareSwift],
    [WIDGET_SWIFT_PATH, artifacts.iosWidgetSwift],
  ] as const) {
    for (const finding of auditNativeFileText(relPath, source)) {
      errors.push(`[native-security:${finding.name ?? "violation"}] ${finding.file}:${finding.lines}`);
    }
  }

  let swiftTryOptionalCount = 0;
  swiftTryOptionalCount += auditSwiftTryOptionalAllowlist(SHARE_SWIFT_PATH, artifacts.iosShareSwift, errors);
  swiftTryOptionalCount += auditSwiftTryOptionalAllowlist(WIDGET_SWIFT_PATH, artifacts.iosWidgetSwift, errors);

  auditIosExtensionInfoPlist(
    `${IOS_SHARE_EXTENSION_NAME}/Info.plist`,
    artifacts.iosShareInfoPlist,
    "com.apple.share-services",
    errors,
  );
  auditIosExtensionInfoPlist(
    `${IOS_WIDGET_EXTENSION_NAME}/Info.plist`,
    artifacts.iosWidgetInfoPlist,
    "com.apple.widgetkit-extension",
    errors,
  );
  auditIosMainAndEntitlements(artifacts, errors);
  auditAndroidManifestAndXml(artifacts, errors);

  return {
    passed: errors.length === 0,
    checkedArtifacts: textEntries.length,
    swiftTryOptionalCount,
    errors,
  };
}

if (import.meta.main) {
  const result = auditNativePluginArtifacts(renderNativePluginArtifacts());
  if (!result.passed) {
    console.error(`[verify:native-plugins] FAIL (${result.errors.length} violation(s)):`);
    for (const error of result.errors) {
      console.error(`  - ${error}`);
    }
    process.exit(1);
  }
  console.log(
    `[verify:native-plugins] PASS (${result.checkedArtifacts} rendered artifacts, ${result.swiftTryOptionalCount} allowlisted Swift try? sites, 0 placeholder/security/contract violations).`,
  );
}
