const {
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
} = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

const IOS_APP_GROUP_ID = "group.app.inkade.mobile";
const IOS_SHARE_STAGING_DIR = "inkade-share-staging";
const IOS_WIDGET_SNAPSHOT_KEY = "inkade_widget_snapshot_v1";
const IOS_SHARE_EXTENSION_NAME = "InkadeShareExtension";
const IOS_WIDGET_EXTENSION_NAME = "InkadeTodayWidget";
const IOS_EMBED_EXTENSIONS_PHASE_NAME = "Embed App Extensions";

function applyIosMainEntitlements(entitlements, appGroupId = IOS_APP_GROUP_ID) {
  const next = { ...(entitlements || {}) };
  const existing = Array.isArray(next["com.apple.security.application-groups"])
    ? next["com.apple.security.application-groups"]
    : [];
  if (!existing.includes(appGroupId)) {
    next["com.apple.security.application-groups"] = [...existing, appGroupId];
  }
  return next;
}

function applyIosMainInfoPlist(infoPlist, appGroupId = IOS_APP_GROUP_ID) {
  return {
    ...(infoPlist || {}),
    InkadeAppGroupIdentifier: appGroupId,
    InkadeShareExtensionEnabled: true,
    InkadeWidgetKitEnabled: true,
  };
}

function buildExtensionEntitlementsPlist(appGroupId = IOS_APP_GROUP_ID) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.application-groups</key>
  <array>
    <string>${appGroupId}</string>
  </array>
</dict>
</plist>
`;
}

function buildIosShareExtensionInfoPlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key>
  <string>Inkade</string>
  <key>CFBundleIdentifier</key>
  <string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleShortVersionString</key>
  <string>$(MARKETING_VERSION)</string>
  <key>CFBundleVersion</key>
  <string>$(CURRENT_PROJECT_VERSION)</string>
  <key>CFBundlePackageType</key>
  <string>XPC!</string>
  <key>CFBundleExecutable</key>
  <string>$(EXECUTABLE_NAME)</string>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionAttributes</key>
    <dict>
      <key>NSExtensionActivationRule</key>
      <dict>
        <key>NSExtensionActivationSupportsText</key>
        <true/>
        <key>NSExtensionActivationSupportsWebURLWithMaxCount</key>
        <integer>1</integer>
        <key>NSExtensionActivationSupportsImageWithMaxCount</key>
        <integer>1</integer>
      </dict>
    </dict>
    <key>NSExtensionPointIdentifier</key>
    <string>com.apple.share-services</string>
    <key>NSExtensionPrincipalClass</key>
    <string>$(PRODUCT_MODULE_NAME).ShareViewController</string>
  </dict>
</dict>
</plist>
`;
}

function buildIosShareExtensionSwift(appGroupId = IOS_APP_GROUP_ID) {
  return `// @generated inkade-ios-share-extension
import Foundation
import Security
import UIKit
import UniformTypeIdentifiers
final class ShareViewController: UIViewController {
  private let appGroupId = "${appGroupId}"
  private let stagingDirName = "${IOS_SHARE_STAGING_DIR}"
  private let maxTextChars = 131072
  private let maxTitleChars = 512
  private let maxStagedFiles = 64
  private let stagingTtlSeconds: TimeInterval = 24 * 60 * 60
  private let maxAttachmentBytes = 10 * 1024 * 1024
  private let stateLock = NSLock()
  private var hasStaged = false
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    stageIncomingItems()
  }
  private func generateHandle() throws -> String {
    var bytes = [UInt8](repeating: 0, count: 16)
    let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
    guard status == errSecSuccess else {
      throw NSError(
        domain: "InkadeShareExtension",
        code: Int(status),
        userInfo: [NSLocalizedDescriptionKey: "SecRandomCopyBytes failed with status \\(status)"]
      )
    }
    let hex = bytes.map { String(format: "%02x", $0) }.joined()
    return "shr_\\(hex)"
  }
  private func clampUtf16(_ value: String, limit: Int) -> String {
    if limit <= 0 { return "" }
    let utf16 = value.utf16
    if utf16.count <= limit { return value }
    var end = limit
    let lastIndex = utf16.index(utf16.startIndex, offsetBy: end - 1)
    let lastUnit = utf16[lastIndex]
    if lastUnit >= 0xD800 && lastUnit <= 0xDBFF {
      end -= 1
    }
    let cutIndex = utf16.index(utf16.startIndex, offsetBy: end)
    guard let stringIndex = String.Index(cutIndex, within: value) else {
      return value
    }
    return String(value[..<stringIndex])
  }
  private func sanitizeBasename(_ raw: String, fallback: String) -> String {
    let base = (raw as NSString).lastPathComponent
    let cleaned = base.replacingOccurrences(of: "..", with: "")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "\\\\", with: "_")
      .replacingOccurrences(of: ":", with: "_")
      .replacingOccurrences(of: "\\0", with: "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return cleaned.isEmpty ? fallback : clampUtf16(cleaned, limit: 255)
  }
  private func removeStagedEntry(jsonURL: URL, dir: URL) {
    let handle = jsonURL.deletingPathExtension().lastPathComponent
    if let data = try? Data(contentsOf: jsonURL),
       let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
       let attachment = obj["attachment"] as? [String: Any],
       let uri = attachment["uri"] as? String,
       !uri.isEmpty,
       !uri.contains(".."),
       !uri.contains("/") {
      try? FileManager.default.removeItem(at: dir.appendingPathComponent(uri))
    }
    if let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) {
      for file in files where file.lastPathComponent.hasPrefix("\\(handle)_") {
        try? FileManager.default.removeItem(at: file)
      }
    }
    try? FileManager.default.removeItem(at: jsonURL)
  }
  private func isStagedEntryExpired(jsonURL: URL, modified: Date, now: Date) -> Bool {
    if now.timeIntervalSince(modified) > stagingTtlSeconds { return true }
    guard let data = try? Data(contentsOf: jsonURL),
          let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let createdAt = (obj["createdAt"] as? NSNumber)?.doubleValue else {
      return true
    }
    let nowMs = now.timeIntervalSince1970 * 1000
    return createdAt <= 0 || nowMs - createdAt > stagingTtlSeconds * 1000
  }
  private func pruneStagingDirectory(_ dir: URL) {
    let fm = FileManager.default
    guard let files = try? fm.contentsOfDirectory(
      at: dir,
      includingPropertiesForKeys: [.contentModificationDateKey],
      options: []
    ) else { return }
    let now = Date()
    var activeJson: [(url: URL, modified: Date)] = []
    for file in files {
      let name = file.lastPathComponent
      let modified = (try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
      if name.hasSuffix(".tmp") {
        try? fm.removeItem(at: file)
      } else if name.hasSuffix(".json") {
        if isStagedEntryExpired(jsonURL: file, modified: modified, now: now) {
          removeStagedEntry(jsonURL: file, dir: dir)
        } else {
          activeJson.append((url: file, modified: modified))
        }
      } else if now.timeIntervalSince(modified) > stagingTtlSeconds {
        try? fm.removeItem(at: file)
      }
    }
    activeJson.sort { $0.modified < $1.modified }
    let maxActive = maxStagedFiles - 1
    let overflow = activeJson.count - maxActive
    if overflow > 0 {
      for index in 0..<overflow {
        removeStagedEntry(jsonURL: activeJson[index].url, dir: dir)
      }
    }
  }
  private func stageImageData(
    _ data: Any?,
    suggestedExt: String,
    suggestedName: String,
    handle: String,
    dir: URL
  ) -> [String: String]? {
    let rawExt = suggestedExt.lowercased()
    var ext = rawExt.isEmpty ? "jpg" : rawExt
    var mimeType = ext == "png" ? "image/png" : "image/jpeg"
    let fileBytes: Data?
    if let fileUrl = data as? URL {
      let urlExt = fileUrl.pathExtension.lowercased()
      if !urlExt.isEmpty {
        ext = urlExt
        mimeType = urlExt == "png" ? "image/png" : (urlExt == "webp" ? "image/webp" : "image/jpeg")
      }
      let declaredSize = (try? fileUrl.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
      if declaredSize > maxAttachmentBytes {
        return nil
      }
      fileBytes = try? Data(contentsOf: fileUrl)
    } else if let image = data as? UIImage {
      if let png = image.pngData() {
        ext = "png"
        mimeType = "image/png"
        fileBytes = png
      } else {
        ext = "jpg"
        mimeType = "image/jpeg"
        fileBytes = image.jpegData(compressionQuality: 0.9)
      }
    } else if let bytes = data as? Data {
      fileBytes = bytes
    } else {
      fileBytes = nil
    }
    guard let bytes = fileBytes, !bytes.isEmpty, bytes.count <= maxAttachmentBytes else { return nil }
    let safeExt = ext.filter { $0.isLetter || $0.isNumber }
    let finalExt = safeExt.isEmpty ? "jpg" : safeExt
    let safeBasename = sanitizeBasename("\\(handle)_img.\\(finalExt)", fallback: "\\(handle)_img.jpg")
    let targetFile = dir.appendingPathComponent(safeBasename)
    do {
      try bytes.write(to: targetFile, options: .atomic)
    } catch {
      try? FileManager.default.removeItem(at: targetFile)
      return nil
    }
    let displayName = sanitizeBasename(suggestedName, fallback: safeBasename)
    return [
      "uri": safeBasename,
      "mimeType": mimeType,
      "name": displayName,
    ]
  }
  private func stageIncomingItems() {
    stateLock.lock()
    if hasStaged {
      stateLock.unlock()
      return
    }
    hasStaged = true
    stateLock.unlock()
    guard let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: appGroupId
    ) else {
      extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
      return
    }
    let dir = container.appendingPathComponent(stagingDirName, isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    pruneStagingDirectory(dir)
    let handle: String
    do {
      handle = try generateHandle()
    } catch {
      extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
      return
    }
    let group = DispatchGroup()
    var collectedText = ""
    var collectedUrl = ""
    var collectedTitle = ""
    var collectedAttachment: [String: String]? = nil
    var attachmentFailed = false
    let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
    for item in items {
      stateLock.lock()
      if collectedTitle.isEmpty, let attrTitle = item.attributedTitle?.string {
        collectedTitle = clampUtf16(attrTitle.trimmingCharacters(in: .whitespacesAndNewlines), limit: maxTitleChars)
      }
      stateLock.unlock()
      for provider in item.attachments ?? [] {
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
          group.enter()
          provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { data, _ in
            defer { group.leave() }
            if let url = data as? URL,
               let scheme = url.scheme?.lowercased(),
               (scheme == "http" || scheme == "https") {
              self.stateLock.lock()
              collectedUrl = url.absoluteString
              self.stateLock.unlock()
            }
          }
        } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
          group.enter()
          let suggestedName = provider.suggestedName ?? ""
          provider.loadItem(forTypeIdentifier: UTType.image.identifier, options: nil) { data, _ in
            defer { group.leave() }
            let staged = self.stageImageData(
              data,
              suggestedExt: "jpg",
              suggestedName: suggestedName,
              handle: handle,
              dir: dir
            )
            self.stateLock.lock()
            if let staged = staged {
              if collectedAttachment == nil {
                collectedAttachment = staged
              }
            } else {
              attachmentFailed = true
            }
            self.stateLock.unlock()
          }
        } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
          group.enter()
          provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { data, _ in
            defer { group.leave() }
            if let text = data as? String {
              let clamped = self.clampUtf16(text.trimmingCharacters(in: .whitespacesAndNewlines), limit: self.maxTextChars)
              self.stateLock.lock()
              collectedText = clamped
              self.stateLock.unlock()
            }
          }
        }
      }
    }
    group.notify(queue: .main) {
      self.stateLock.lock()
      let finalText = collectedText
      let finalUrl = collectedUrl
      let finalTitle = collectedTitle
      let finalAttachment = collectedAttachment
      let finalAttachmentFailed = attachmentFailed
      self.stateLock.unlock()
      if finalAttachmentFailed {
        self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
        return
      }
      if finalText.isEmpty && finalUrl.isEmpty && finalTitle.isEmpty && finalAttachment == nil {
        self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
        return
      }
      var payload: [String: Any] = [
        "handle": handle,
        "text": finalText,
        "title": finalTitle,
        "url": finalUrl,
        "createdAt": Int64(Date().timeIntervalSince1970 * 1000),
        "consumed": false,
      ]
      if let finalAttachment = finalAttachment {
        payload["attachment"] = finalAttachment
      }
      guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []) else {
        self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
        return
      }
      let target = dir.appendingPathComponent("\\(handle).json")
      do {
        try data.write(to: target, options: .atomic)
      } catch {
        try? FileManager.default.removeItem(at: target)
        self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
        return
      }
      guard let deepLink = URL(string: "inkade://capture?shareHandle=\\(handle)") else {
        self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
        return
      }
      self.openHostApp(url: deepLink) {
        self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
      }
    }
  }
  private func openHostApp(url: URL, completion: @escaping () -> Void) {
    var finished = false
    let finishOnce: () -> Void = {
      DispatchQueue.main.async {
        if finished { return }
        finished = true
        completion()
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) {
      finishOnce()
    }
    DispatchQueue.main.async {
      var responder: UIResponder? = self
      while responder != nil {
        if let application = responder as? UIApplication {
          application.open(url, options: [:]) { _ in
            finishOnce()
          }
          return
        }
        responder = responder?.next
      }
      finishOnce()
    }
  }
}
`;
}function buildIosWidgetInfoPlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key>
  <string>Inkade Today</string>
  <key>CFBundleIdentifier</key>
  <string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleShortVersionString</key>
  <string>$(MARKETING_VERSION)</string>
  <key>CFBundleVersion</key>
  <string>$(CURRENT_PROJECT_VERSION)</string>
  <key>CFBundlePackageType</key>
  <string>XPC!</string>
  <key>CFBundleExecutable</key>
  <string>$(EXECUTABLE_NAME)</string>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionPointIdentifier</key>
    <string>com.apple.widgetkit-extension</string>
  </dict>
</dict>
</plist>
`;
}

function buildIosWidgetSwift(appGroupId = IOS_APP_GROUP_ID) {
  return `// @generated inkade-ios-widgetkit
import SwiftUI
import WidgetKit

struct InkadeWidgetTask: Codable, Identifiable {
  var id: String { taskId }
  let taskId: String
  let title: String
  let completed: Bool
  let scheduledSlot: String?
  let toggleProof: String?
}

struct InkadeWidgetSnapshot: Codable {
  let schemaVersion: Int
  let workspaceId: String
  let workspaceName: String
  let lockscreenRedacted: Bool
  let taskCount: Int
  let completedCount: Int
  let tasks: [InkadeWidgetTask]
  let updatedAt: String
}

struct InkadeTodayEntry: TimelineEntry {
  let date: Date
  let snapshot: InkadeWidgetSnapshot?
}

struct InkadeTodayProvider: TimelineProvider {
  private let appGroupId = "${appGroupId}"
  private let snapshotKey = "${IOS_WIDGET_SNAPSHOT_KEY}"

  func placeholder(in context: Context) -> InkadeTodayEntry {
    InkadeTodayEntry(date: Date(), snapshot: nil)
  }

  func getSnapshot(in context: Context, completion: @escaping (InkadeTodayEntry) -> Void) {
    completion(InkadeTodayEntry(date: Date(), snapshot: loadSnapshot()))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<InkadeTodayEntry>) -> Void) {
    let entry = InkadeTodayEntry(date: Date(), snapshot: loadSnapshot())
    let next = Calendar.current.date(byAdding: .minute, value: 30, to: Date()) ?? Date()
    completion(Timeline(entries: [entry], policy: .after(next)))
  }

  private func loadSnapshot() -> InkadeWidgetSnapshot? {
    guard let defaults = UserDefaults(suiteName: appGroupId),
          let raw = defaults.string(forKey: snapshotKey),
          let data = raw.data(using: .utf8) else {
      return nil
    }
    return try? JSONDecoder().decode(InkadeWidgetSnapshot.self, from: data)
  }
}

struct InkadeTodayWidgetView: View {
  let entry: InkadeTodayEntry
  @Environment(\\.redactionReasons) private var redactionReasons

  var body: some View {
    let hideTitles = (entry.snapshot?.lockscreenRedacted ?? false) || redactionReasons.contains(.privacy)
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(hideTitles ? "Inkade" : (entry.snapshot?.workspaceName ?? "Inkade"))
          .font(.headline)
          .lineLimit(1)
        Spacer()
        if let captureUrl = URL(string: "inkade://capture") {
          Link(destination: captureUrl) {
            Text("+").font(.title3.bold())
          }
        }
      }
      if let snap = entry.snapshot {
        if hideTitles {
          let remaining = max(0, snap.taskCount - snap.completedCount)
          Text("\\(remaining) / \\(snap.taskCount)")
            .font(.subheadline)
            .privacySensitive()
        } else {
          ForEach(Array(snap.tasks.prefix(5))) { task in
            if let toggleUrl = buildToggleUrl(workspaceId: snap.workspaceId, task: task) {
              Link(destination: toggleUrl) {
                HStack(spacing: 6) {
                  Text(task.completed ? "[x]" : "[ ]")
                    .font(.caption.monospaced())
                  Text(task.title)
                    .font(.subheadline)
                    .lineLimit(1)
                }
              }
            } else {
              HStack(spacing: 6) {
                Text(task.completed ? "[x]" : "[ ]")
                  .font(.caption.monospaced())
                Text(task.title)
                  .font(.subheadline)
                  .lineLimit(1)
              }
            }
          }
        }
      }
      Spacer(minLength: 0)
    }
    .padding(12)
  }

  private func buildToggleUrl(workspaceId: String, task: InkadeWidgetTask) -> URL? {
    guard let proof = task.toggleProof?.trimmingCharacters(in: .whitespacesAndNewlines),
          proof.range(of: "^[0-9a-f]{32}$", options: .regularExpression) != nil else {
      return nil
    }
    var comps = URLComponents()
    comps.scheme = "inkade"
    comps.host = "widget-action"
    comps.queryItems = [
      URLQueryItem(name: "action", value: "toggle-task"),
      URLQueryItem(name: "taskId", value: task.taskId),
      URLQueryItem(name: "expectedCompleted", value: task.completed ? "false" : "true"),
      URLQueryItem(name: "workspaceId", value: workspaceId),
      URLQueryItem(name: "proof", value: proof),
    ]
    return comps.url
  }
}

@main
struct InkadeTodayWidget: Widget {
  let kind = "InkadeTodayWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: InkadeTodayProvider()) { entry in
      InkadeTodayWidgetView(entry: entry)
    }
    .configurationDisplayName("Inkade Today")
    .description("Shows up to 5 today tasks with lockscreen privacy protection.")
    .supportedFamilies([.systemSmall, .systemMedium])
  }
}
`;
}

function stripQuotes(value) {
  if (typeof value !== "string") return "";
  return value.replace(/^"+|"+$/g, "");
}

function findMainAppTarget(project) {
  const nativeTargets = project.pbxNativeTargetSection();
  for (const [key, value] of Object.entries(nativeTargets || {})) {
    if (key.endsWith("_comment") || !value) continue;
    if (stripQuotes(value.productType) === "com.apple.product-type.application") {
      return { uuid: key, target: value };
    }
  }
  const first = typeof project.getFirstTarget === "function" ? project.getFirstTarget() : null;
  if (first && first.uuid && first.firstTarget) {
    return { uuid: first.uuid, target: first.firstTarget };
  }
  return null;
}

function findTargetByName(project, targetName) {
  const nativeTargets = project.pbxNativeTargetSection();
  for (const [key, value] of Object.entries(nativeTargets || {})) {
    if (key.endsWith("_comment") || !value) continue;
    if (stripQuotes(value.name) === targetName) {
      return { uuid: key, target: value };
    }
  }
  return null;
}

function resolveMainBundleIdentifier(project, mainTarget, fallback) {
  if (fallback && typeof fallback === "string") return fallback.trim();
  const configs = project.pbxXCBuildConfigurationSection() || {};
  const listSection = project.pbxXCConfigurationList() || {};
  const listEntry = listSection[mainTarget.buildConfigurationList];
  const refs = (listEntry && listEntry.buildConfigurations) || [];
  for (const ref of refs) {
    const cfg = configs[ref.value];
    const id = stripQuotes(cfg && cfg.buildSettings && cfg.buildSettings.PRODUCT_BUNDLE_IDENTIFIER);
    if (id && !id.includes("$(")) return id;
  }
  return "app.inkade.mobile";
}

function ensureEmbedExtensionsCopyPhase(project, mainTargetUuid, mainTarget) {
  const objects = project.hash.project.objects;
  objects.PBXCopyFilesBuildPhase = objects.PBXCopyFilesBuildPhase || {};
  const copyPhases = objects.PBXCopyFilesBuildPhase;
  const phases = mainTarget.buildPhases || [];

  for (const ref of phases) {
    const phase = copyPhases[ref.value];
    if (!phase) continue;
    const phaseName = stripQuotes(phase.name);
    if (phaseName === IOS_EMBED_EXTENSIONS_PHASE_NAME) {
      phase.name = `"${IOS_EMBED_EXTENSIONS_PHASE_NAME}"`;
      phase.dstSubfolderSpec = 13;
      phase.dstPath = '""';
      return { uuid: ref.value, phase };
    }
  }

  const created = project.addBuildPhase(
    [],
    "PBXCopyFilesBuildPhase",
    IOS_EMBED_EXTENSIONS_PHASE_NAME,
    mainTargetUuid,
    "app_extension",
  );
  if (created && created.uuid && copyPhases[created.uuid]) {
    copyPhases[created.uuid].dstSubfolderSpec = 13;
    copyPhases[created.uuid].dstPath = '""';
    return { uuid: created.uuid, phase: copyPhases[created.uuid] };
  }
  return null;
}

function configureExtensionBuildSettings(project, targetObj, spec) {
  const configs = project.pbxXCBuildConfigurationSection() || {};
  const listSection = project.pbxXCConfigurationList() || {};
  const listEntry = listSection[targetObj.buildConfigurationList];
  const refs = (listEntry && listEntry.buildConfigurations) || [];
  for (const ref of refs) {
    const cfg = configs[ref.value];
    if (!cfg) continue;
    cfg.buildSettings = cfg.buildSettings || {};
    cfg.buildSettings.CODE_SIGN_ENTITLEMENTS = `"${spec.folder}/${spec.entitlementsFile}"`;
    cfg.buildSettings.INFOPLIST_FILE = `"${spec.folder}/${spec.infoPlistFile}"`;
    cfg.buildSettings.PRODUCT_BUNDLE_IDENTIFIER = `"${spec.bundleId}"`;
    cfg.buildSettings.PRODUCT_NAME = '"$(TARGET_NAME)"';
    cfg.buildSettings.SKIP_INSTALL = "YES";
    cfg.buildSettings.SWIFT_VERSION = "5.0";
    cfg.buildSettings.TARGETED_DEVICE_FAMILY = '"1,2"';
    cfg.buildSettings.MARKETING_VERSION = "1.0";
    cfg.buildSettings.CURRENT_PROJECT_VERSION = "1";
    cfg.buildSettings.LD_RUNPATH_SEARCH_PATHS =
      '"$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks"';
  }
}

function ensureExtensionGroupAndSources(project, targetUuid, targetObj, spec) {
  const objects = project.hash.project.objects;
  objects.PBXSourcesBuildPhase = objects.PBXSourcesBuildPhase || {};
  const sourcesPhases = objects.PBXSourcesBuildPhase;

  let hasSourcesPhase = false;
  for (const ref of targetObj.buildPhases || []) {
    if (sourcesPhases[ref.value]) {
      hasSourcesPhase = true;
      break;
    }
  }
  const sourcePath = `${spec.folder}/${spec.sourceFile}`;
  if (!hasSourcesPhase) {
    project.addBuildPhase(
      [sourcePath],
      "PBXSourcesBuildPhase",
      "Sources",
      targetUuid,
    );
  }
  if (!project.pbxGroupByName(spec.folder)) {
    const group = project.addPbxGroup(
      [spec.sourceFile, spec.infoPlistFile, spec.entitlementsFile],
      spec.folder,
      spec.folder,
    );
    const rootProject = project.getFirstProject().firstProject;
    if (rootProject && rootProject.mainGroup && group && group.uuid) {
      project.addToPbxGroup(group.uuid, rootProject.mainGroup);
    }
  }
}

function ensureProductEmbeddedOnce(project, embedPhase, targetObj) {
  if (!embedPhase || !embedPhase.phase) return;
  const objects = project.hash.project.objects;
  objects.PBXBuildFile = objects.PBXBuildFile || {};
  const buildFiles = objects.PBXBuildFile;
  const productRef = targetObj.productReference;
  if (!productRef) return;

  const alreadyEmbedded = (embedPhase.phase.files || []).some((fileRef) => {
    const buildFile = buildFiles[fileRef.value];
    return buildFile && buildFile.fileRef === productRef;
  });
  if (alreadyEmbedded) return;

  const fileRefEntry = (objects.PBXFileReference || {})[productRef];
  const comment = stripQuotes((fileRefEntry && (fileRefEntry.name || fileRefEntry.path)) || targetObj.name);
  const buildFileUuid = project.generateUuid();
  buildFiles[buildFileUuid] = {
    isa: "PBXBuildFile",
    fileRef: productRef,
    fileRef_comment: comment,
    settings: { ATTRIBUTES: ["RemoveHeadersOnCopy"] },
  };
  buildFiles[`${buildFileUuid}_comment`] = `${comment} in ${IOS_EMBED_EXTENSIONS_PHASE_NAME}`;
  embedPhase.phase.files = embedPhase.phase.files || [];
  embedPhase.phase.files.push({
    value: buildFileUuid,
    comment: `${comment} in ${IOS_EMBED_EXTENSIONS_PHASE_NAME}`,
  });
}

function phaseContainsOwnedExtensionProduct(
  phase,
  registeredTargets,
  objects,
) {
  const buildFiles = objects.PBXBuildFile || {};
  const ownedProductRefs = new Set(
    registeredTargets.map((entry) => entry.target?.productReference).filter(Boolean),
  );
  const files = Array.isArray(phase.files) ? phase.files : [];
  for (const fileRef of files) {
    const buildFile = buildFiles[fileRef.value];
    if (buildFile && ownedProductRefs.has(buildFile.fileRef)) return true;
  }
  return false;
}

function removeDuplicateExtensionCopyPhases(
  project,
  mainTarget,
  canonicalEmbedUuid,
  pluginOwnedPhaseIds = new Set(),
  registeredTargets = [],
) {
  const objects = project.hash.project.objects;
  const copyPhases = objects.PBXCopyFilesBuildPhase || {};
  const kept = [];
  for (const ref of mainTarget.buildPhases || []) {
    const phase = copyPhases[ref.value];
    if (
      phase &&
      ref.value !== canonicalEmbedUuid &&
      (stripQuotes(phase.name) === IOS_EMBED_EXTENSIONS_PHASE_NAME ||
        pluginOwnedPhaseIds.has(ref.value) ||
        (stripQuotes(phase.name) === "Copy Files" &&
          phaseContainsOwnedExtensionProduct(phase, registeredTargets, objects)))
    ) {
      delete copyPhases[ref.value];
      delete copyPhases[`${ref.value}_comment`];
      continue;
    }
    kept.push(ref);
  }
  mainTarget.buildPhases = kept;
}

/**
 * Idempotently registers `InkadeShareExtension` and `InkadeTodayWidget` as `app_extension`
 * targets inside an `xcode.project`, complete with Sources build phases, App Group entitlements,
 * Info.plist paths, target dependencies, and a single `Embed App Extensions` copy-files phase.
 */
function applyIosExtensionTargetsToXcodeProject(project, options = {}) {
  if (!project || !project.hash || !project.hash.project || !project.hash.project.objects) {
    throw new Error("[with-ios-share-and-widgets] Invalid Xcode project structure: missing hash.project.objects.");
  }
  if (typeof project.pbxNativeTargetSection !== "function") {
    throw new Error("[with-ios-share-and-widgets] Invalid Xcode project structure: missing pbxNativeTargetSection().");
  }
  const objects = project.hash.project.objects;
  objects.XCBuildConfiguration = objects.XCBuildConfiguration || {};
  objects.XCConfigurationList = objects.XCConfigurationList || {};
  objects.PBXBuildFile = objects.PBXBuildFile || {};
  objects.PBXFileReference = objects.PBXFileReference || {};
  objects.PBXTargetDependency = objects.PBXTargetDependency || {};
  objects.PBXContainerItemProxy = objects.PBXContainerItemProxy || {};
  objects.PBXCopyFilesBuildPhase = objects.PBXCopyFilesBuildPhase || {};
  objects.PBXSourcesBuildPhase = objects.PBXSourcesBuildPhase || {};

  const mainEntry = findMainAppTarget(project);
  if (!mainEntry) {
    throw new Error("[with-ios-share-and-widgets] Missing main iOS application target (com.apple.product-type.application) in Xcode project.");
  }
  const appBundleId = resolveMainBundleIdentifier(project, mainEntry.target, options.bundleIdentifier);
  const specs = [
    {
      name: IOS_SHARE_EXTENSION_NAME,
      folder: IOS_SHARE_EXTENSION_NAME,
      bundleId: `${appBundleId}.ShareExtension`,
      sourceFile: "ShareViewController.swift",
      infoPlistFile: "Info.plist",
      entitlementsFile: `${IOS_SHARE_EXTENSION_NAME}.entitlements`,
    },
    {
      name: IOS_WIDGET_EXTENSION_NAME,
      folder: IOS_WIDGET_EXTENSION_NAME,
      bundleId: `${appBundleId}.TodayWidget`,
      sourceFile: "InkadeTodayWidget.swift",
      infoPlistFile: "Info.plist",
      entitlementsFile: `${IOS_WIDGET_EXTENSION_NAME}.entitlements`,
    },
  ];

  const embedPhase = ensureEmbedExtensionsCopyPhase(project, mainEntry.uuid, mainEntry.target);
  if (!embedPhase) {
    throw new Error(`[with-ios-share-and-widgets] Failed to locate or create "${IOS_EMBED_EXTENSIONS_PHASE_NAME}" copy-files build phase.`);
  }
  const registeredTargets = [];
  const pluginOwnedPhaseIds = new Set();
  const copyPhasesSection = () => objects.PBXCopyFilesBuildPhase || {};

  for (const spec of specs) {
    let existing = findTargetByName(project, spec.name);
    if (!existing) {
      const beforePhaseIds = new Set(Object.keys(copyPhasesSection()));
      const added = project.addTarget(spec.name, "app_extension", spec.folder, spec.bundleId);
      existing = { uuid: added.uuid, target: added.pbxNativeTarget };
      for (const key of Object.keys(copyPhasesSection())) {
        if (!key.endsWith("_comment") && !beforePhaseIds.has(key)) {
          pluginOwnedPhaseIds.add(key);
        }
      }
    }
    configureExtensionBuildSettings(project, existing.target, spec);
    ensureExtensionGroupAndSources(project, existing.uuid, existing.target, spec);
    ensureProductEmbeddedOnce(project, embedPhase, existing.target);
    registeredTargets.push(existing);
  }

  if (embedPhase) {
    removeDuplicateExtensionCopyPhases(
      project,
      mainEntry.target,
      embedPhase.uuid,
      pluginOwnedPhaseIds,
      registeredTargets,
    );
  }

  const existingDeps = new Set(
    (mainEntry.target.dependencies || [])
      .map((ref) => objects.PBXTargetDependency[ref.value]?.target)
      .filter(Boolean),
  );
  for (const ext of registeredTargets) {
    if (!existingDeps.has(ext.uuid)) {
      project.addTargetDependency(mainEntry.uuid, [ext.uuid]);
    }
  }

  return project;
}

function writeFileIdempotent(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf8") === content) {
    return;
  }
  fs.writeFileSync(filePath, content, "utf8");
}

function withIosShareAndWidgets(config, options = {}) {
  const appGroupId = options.appGroupId || IOS_APP_GROUP_ID;
  const bundleIdentifier = options.bundleIdentifier || config?.ios?.bundleIdentifier;
  let nextConfig = withEntitlementsPlist(config, (mod) => {
    mod.modResults = applyIosMainEntitlements(mod.modResults, appGroupId);
    return mod;
  });

  nextConfig = withInfoPlist(nextConfig, (mod) => {
    mod.modResults = applyIosMainInfoPlist(mod.modResults, appGroupId);
    return mod;
  });

  nextConfig = withXcodeProject(nextConfig, (mod) => {
    applyIosExtensionTargetsToXcodeProject(mod.modResults, {
      appGroupId,
      bundleIdentifier,
    });
    return mod;
  });

  nextConfig = withDangerousMod(nextConfig, [
    "ios",
    (mod) => {
      const iosRoot = mod.modRequest.platformProjectRoot;
      const shareDir = path.join(iosRoot, IOS_SHARE_EXTENSION_NAME);
      writeFileIdempotent(path.join(shareDir, "ShareViewController.swift"), buildIosShareExtensionSwift(appGroupId));
      writeFileIdempotent(path.join(shareDir, "Info.plist"), buildIosShareExtensionInfoPlist());
      writeFileIdempotent(path.join(shareDir, `${IOS_SHARE_EXTENSION_NAME}.entitlements`), buildExtensionEntitlementsPlist(appGroupId));

      const widgetDir = path.join(iosRoot, IOS_WIDGET_EXTENSION_NAME);
      writeFileIdempotent(path.join(widgetDir, "InkadeTodayWidget.swift"), buildIosWidgetSwift(appGroupId));
      writeFileIdempotent(path.join(widgetDir, "Info.plist"), buildIosWidgetInfoPlist());
      writeFileIdempotent(path.join(widgetDir, `${IOS_WIDGET_EXTENSION_NAME}.entitlements`), buildExtensionEntitlementsPlist(appGroupId));
      return mod;
    },
  ]);

  return nextConfig;
}

module.exports = withIosShareAndWidgets;
module.exports.IOS_APP_GROUP_ID = IOS_APP_GROUP_ID;
module.exports.IOS_SHARE_STAGING_DIR = IOS_SHARE_STAGING_DIR;
module.exports.IOS_WIDGET_SNAPSHOT_KEY = IOS_WIDGET_SNAPSHOT_KEY;
module.exports.IOS_SHARE_EXTENSION_NAME = IOS_SHARE_EXTENSION_NAME;
module.exports.IOS_WIDGET_EXTENSION_NAME = IOS_WIDGET_EXTENSION_NAME;
module.exports.IOS_EMBED_EXTENSIONS_PHASE_NAME = IOS_EMBED_EXTENSIONS_PHASE_NAME;
module.exports.applyIosMainEntitlements = applyIosMainEntitlements;
module.exports.applyIosMainInfoPlist = applyIosMainInfoPlist;
module.exports.applyIosExtensionTargetsToXcodeProject = applyIosExtensionTargetsToXcodeProject;
module.exports.buildIosShareExtensionSwift = buildIosShareExtensionSwift;
module.exports.buildIosShareExtensionInfoPlist = buildIosShareExtensionInfoPlist;
module.exports.buildIosWidgetSwift = buildIosWidgetSwift;
module.exports.buildIosWidgetInfoPlist = buildIosWidgetInfoPlist;
module.exports.buildExtensionEntitlementsPlist = buildExtensionEntitlementsPlist;
