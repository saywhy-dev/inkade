import ExpoModulesCore
import Foundation
import Security
import SQLite3
import WebKit
#if canImport(WidgetKit)
import WidgetKit
#endif

private let inkadeOfflineScheme = "inkade-app"
private let inkadeOfflineHost = "localhost"
private let inkadeAppGroupId = "group.app.inkade.mobile"
private let inkadeShareStagingDirName = "inkade-share-staging"
private let inkadeShareStagingTtlMs: Double = 24 * 60 * 60 * 1000
private let inkadeWidgetSnapshotKey = "inkade_widget_snapshot_v1"
private let maxNativeHttpResponseBytes = 16 * 1024 * 1024
private func makeStaticRegex(_ pattern: String, label: String) -> NSRegularExpression? {
  do {
    return try NSRegularExpression(pattern: pattern, options: [])
  } catch let error as NSError {
    logNativeError("regex.compile:\(label)", path: nil, error: error)
    return nil
  }
}

private func isFileNotFoundError(_ error: NSError) -> Bool {
  return error.domain == NSCocoaErrorDomain &&
    (error.code == NSFileNoSuchFileError || error.code == NSFileReadNoSuchFileError)
}

private func logNativeError(_ operation: String, path: String?, error: NSError) {
  let pathSuffix = path.map { " path=\($0)" } ?? ""
  NSLog(
    "[InkadeOfflineShell] %@ failed domain=%@ code=%ld%@ message=%@",
    operation,
    error.domain,
    error.code,
    pathSuffix,
    error.localizedDescription
  )
}

private func wrapNativeError(code: Int, operation: String, underlying: NSError) -> NSError {
  return NSError(
    domain: "InkadeOfflineShell",
    code: code,
    userInfo: [
      NSLocalizedDescriptionKey: "\(operation) failed: \(underlying.localizedDescription)",
      NSUnderlyingErrorKey: underlying,
      "inkadeOperation": operation,
      "inkadeErrorDomain": underlying.domain,
      "inkadeErrorCode": underlying.code,
    ]
  )
}

private let shareHandleRegex = makeStaticRegex("^[A-Za-z0-9_-]{8,64}$", label: "shareHandle")
private let shareAttachmentBasenameRegex = makeStaticRegex(
  "^[A-Za-z0-9._-]{1,255}$",
  label: "shareAttachmentBasename"
)
private let attachmentDownloadRegex = makeStaticRegex(
  "^/api/v1/attachments/([A-Za-z0-9_-]+)/download$",
  label: "attachmentDownload"
)

private func mimeTypeForPath(_ path: String) -> String {
  let ext = (path as NSString).pathExtension.lowercased()
  switch ext {
  case "html", "htm":
    return "text/html; charset=utf-8"
  case "js", "mjs":
    return "application/javascript; charset=utf-8"
  case "css":
    return "text/css; charset=utf-8"
  case "json", "webmanifest":
    return "application/json; charset=utf-8"
  case "svg":
    return "image/svg+xml"
  case "png":
    return "image/png"
  case "jpg", "jpeg":
    return "image/jpeg"
  case "webp":
    return "image/webp"
  case "gif":
    return "image/gif"
  case "ico":
    return "image/x-icon"
  case "woff2":
    return "font/woff2"
  case "woff":
    return "font/woff"
  case "pdf":
    return "application/pdf"
  default:
    return "application/octet-stream"
  }
}

private func isAllowedOfflinePath(_ rawPath: String) -> Bool {
  if rawPath.isEmpty || rawPath.contains("\\") || rawPath.contains("\0") {
    return false
  }
  guard rawPath.hasPrefix("/"), !rawPath.hasPrefix("//") else {
    return false
  }
  for segment in rawPath.split(separator: "/", omittingEmptySubsequences: false) {
    let decoded = String(segment).removingPercentEncoding ?? ""
    let decodedTwice = decoded.removingPercentEncoding ?? decoded
    if segment == "." || segment == ".." ||
       decoded == "." || decoded == ".." ||
       decodedTwice == "." || decodedTwice == ".." ||
       decoded.contains("/") || decoded.contains("\\") ||
       decodedTwice.contains("/") || decodedTwice.contains("\\") {
      return false
    }
  }
  let decodedPath = (rawPath.removingPercentEncoding ?? rawPath)
  if decodedPath == "/api" || decodedPath.hasPrefix("/api/") {
    guard let regex = attachmentDownloadRegex else { return false }
    let range = NSRange(location: 0, length: decodedPath.utf16.count)
    return regex.firstMatch(in: decodedPath, options: [], range: range) != nil
  }
  return true
}

private func extractAttachmentId(from path: String) -> String? {
  guard let regex = attachmentDownloadRegex else { return nil }
  let range = NSRange(location: 0, length: path.utf16.count)
  guard let match = regex.firstMatch(in: path, options: [], range: range),
        let idRange = Range(match.range(at: 1), in: path) else {
    return nil
  }
  return String(path[idRange])
}

public final class InkadeOfflineSchemeHandler: NSObject, WKURLSchemeHandler {
  public static let shared = InkadeOfflineSchemeHandler()

  private let lock = NSLock()
  private let sqliteQueue = DispatchQueue(label: "app.inkade.mobile.offline-shell.sqlite")
  private var attachmentsDir: URL?
  private var sqliteDbPath: String?

  public func configure(attachmentsDirPath: String?, sqliteDbPath: String?) {
    if let dir = attachmentsDirPath, !dir.isEmpty {
      lock.lock()
      self.attachmentsDir = URL(fileURLWithPath: dir, isDirectory: true)
      lock.unlock()
    }
    if let db = sqliteDbPath, !db.isEmpty {
      sqliteQueue.sync {
        self.sqliteDbPath = db
      }
    }
  }

  public func releaseSqliteDbPath() {
    sqliteQueue.sync {
      self.sqliteDbPath = nil
    }
  }

  public func verifyDatabaseFilesRemoved(dbNameOrPath: String, defaultDir: String?) throws -> [String] {
    let trimmed = dbNameOrPath.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return [] }
    let rootUrl: URL
    if let dir = defaultDir, !dir.isEmpty {
      rootUrl = URL(fileURLWithPath: dir, isDirectory: true)
    } else if let docDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
      rootUrl = docDir.appendingPathComponent("SQLite", isDirectory: true)
    } else {
      return []
    }
    let canonicalRoot = rootUrl.resolvingSymlinksInPath().standardizedFileURL.path
    let rootPrefix = canonicalRoot.hasSuffix("/") ? canonicalRoot : canonicalRoot + "/"

    let candidateUrl: URL
    if trimmed.hasPrefix("file:") {
      guard let fileUrl = URL(string: trimmed) else {
        throw NSError(
          domain: "InkadeOfflineShell",
          code: 403,
          userInfo: [NSLocalizedDescriptionKey: "Invalid database file URL"]
        )
      }
      candidateUrl = fileUrl
    } else if trimmed.hasPrefix("/") {
      candidateUrl = URL(fileURLWithPath: trimmed)
    } else {
      candidateUrl = rootUrl.appendingPathComponent(trimmed)
    }

    let canonicalBaseUrl = candidateUrl.resolvingSymlinksInPath().standardizedFileURL
    let basePath = canonicalBaseUrl.path
    guard basePath.hasPrefix(rootPrefix) else {
      throw NSError(
        domain: "InkadeOfflineShell",
        code: 403,
        userInfo: [NSLocalizedDescriptionKey: "Database path escapes SQLite directory"]
      )
    }

    let fileManager = FileManager.default
    var remaining: [String] = []
    for candidate in [basePath, basePath + "-wal", basePath + "-shm"] {
      let resolvedCandidate = URL(fileURLWithPath: candidate).resolvingSymlinksInPath().standardizedFileURL.path
      guard resolvedCandidate.hasPrefix(rootPrefix) else {
        throw NSError(
          domain: "InkadeOfflineShell",
          code: 403,
          userInfo: [NSLocalizedDescriptionKey: "Database sidecar path escapes SQLite directory"]
        )
      }
      if fileManager.fileExists(atPath: resolvedCandidate) {
        if resolvedCandidate != basePath {
          do {
            try fileManager.removeItem(atPath: resolvedCandidate)
          } catch let error as NSError {
            if !isFileNotFoundError(error) {
              logNativeError(
                "verifyDatabaseFilesRemoved.removeSidecar",
                path: resolvedCandidate,
                error: error
              )
            }
          }
        }
        if fileManager.fileExists(atPath: resolvedCandidate) {
          remaining.append(resolvedCandidate)
        }
      }
    }
    return remaining
  }

  public func webDistRootURL() -> URL? {
    let candidateRoots = [
      Bundle.main.resourceURL,
      Bundle(for: InkadeOfflineShellModule.self).resourceURL,
    ].compactMap { $0 }

    for root in candidateRoots {
      let bundled = root.appendingPathComponent("web-dist", isDirectory: true)
      if FileManager.default.fileExists(atPath: bundled.appendingPathComponent("index.html").path) {
        return bundled
      }
    }
    return nil
  }

  public func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    let request = urlSchemeTask.request
    guard let url = request.url,
          url.scheme?.lowercased() == inkadeOfflineScheme,
          url.host?.lowercased() == inkadeOfflineHost else {
      finishWithErrorResponse(task: urlSchemeTask, url: request.url, status: 403, message: "Forbidden origin")
      return
    }

    let method = (request.httpMethod ?? "GET").uppercased()
    guard method == "GET" || method == "HEAD" else {
      finishWithErrorResponse(task: urlSchemeTask, url: url, status: 405, message: "Method Not Allowed")
      return
    }

    let rawPath = url.path.isEmpty ? "/index.html" : url.path
    guard isAllowedOfflinePath(rawPath) else {
      finishWithErrorResponse(task: urlSchemeTask, url: url, status: 403, message: "Forbidden path")
      return
    }

    if let attachmentId = extractAttachmentId(from: rawPath) {
      serveAttachment(attachmentId: attachmentId, headOnly: method == "HEAD", url: url, task: urlSchemeTask)
      return
    }

    serveBundledStaticAsset(rawPath: rawPath, headOnly: method == "HEAD", url: url, task: urlSchemeTask)
  }

  public func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
    // Synchronous local bundle & cache reads complete within webView(_:start:).
  }

  private func serveBundledStaticAsset(
    rawPath: String,
    headOnly: Bool,
    url: URL,
    task: WKURLSchemeTask
  ) {
    guard let rootURL = webDistRootURL() else {
      finishWithErrorResponse(task: task, url: url, status: 404, message: "Bundled web-dist missing")
      return
    }

    let canonicalRoot = rootURL.standardizedFileURL.path
    let trimmed = rawPath == "/" ? "index.html" : String(rawPath.dropFirst())
    let candidateURL = rootURL.appendingPathComponent(trimmed).standardizedFileURL
    guard candidateURL.path == canonicalRoot || candidateURL.path.hasPrefix(canonicalRoot + "/") else {
      finishWithErrorResponse(task: task, url: url, status: 403, message: "Path traversal blocked")
      return
    }

    var targetURL = candidateURL
    var isDir: ObjCBool = false
    if !FileManager.default.fileExists(atPath: targetURL.path, isDirectory: &isDir) || isDir.boolValue {
      if !(trimmed as NSString).pathExtension.isEmpty {
        finishWithErrorResponse(task: task, url: url, status: 404, message: "Static asset not found")
        return
      }
      targetURL = rootURL.appendingPathComponent("index.html").standardizedFileURL
    }

    let rawData: Data
    do {
      rawData = try Data(contentsOf: targetURL)
    } catch let error as NSError {
      if isFileNotFoundError(error) {
        finishWithErrorResponse(task: task, url: url, status: 404, message: "Bundled asset not found")
      } else {
        logNativeError("serveBundledStaticAsset.read", path: targetURL.path, error: error)
        finishWithErrorResponse(task: task, url: url, status: 500, message: "Failed to read bundled asset")
      }
      return
    }

    var data = rawData
    let isIndexHtml = targetURL.lastPathComponent == "index.html"
    if isIndexHtml, let html = String(data: rawData, encoding: .utf8),
       html.range(of: "<base\\b", options: [.regularExpression, .caseInsensitive]) == nil {
      if let headRange = html.range(of: "<head[^>]*>", options: [.regularExpression, .caseInsensitive]) {
        var patched = html
        patched.insert(contentsOf: "<base href=\"/\" />", at: headRange.upperBound)
        data = Data(patched.utf8)
      } else {
        data = Data(("<base href=\"/\" />" + html).utf8)
      }
    }

    let mimeType = mimeTypeForPath(targetURL.path)
    let headers: [String: String] = [
      "Content-Type": mimeType,
      "Content-Length": "\(data.count)",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": isIndexHtml ? "no-cache" : "public, max-age=31536000, immutable"
    ]
    finishWithDataResponse(task: task, url: url, status: 200, headers: headers, data: headOnly ? Data() : data)
  }

  private func serveAttachment(
    attachmentId: String,
    headOnly: Bool,
    url: URL,
    task: WKURLSchemeTask
  ) {
    lock.lock()
    let cachedDir = attachmentsDir
    lock.unlock()

    if let dir = cachedDir {
      let canonicalRoot = dir.resolvingSymlinksInPath().standardizedFileURL.path
      let rootPrefix = canonicalRoot.hasSuffix("/") ? canonicalRoot : canonicalRoot + "/"
      let cachedFile = dir.appendingPathComponent(attachmentId).resolvingSymlinksInPath().standardizedFileURL
      if cachedFile.path.hasPrefix(rootPrefix) {
        do {
          let data = try Data(contentsOf: cachedFile)
          let headers: [String: String] = [
            "Content-Type": "application/octet-stream",
            "Content-Length": "\(data.count)",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Cache-Control": "no-store"
          ]
          finishWithDataResponse(task: task, url: url, status: 200, headers: headers, data: headOnly ? Data() : data)
          return
        } catch let error as NSError {
          if !isFileNotFoundError(error) {
            logNativeError("serveAttachment.readCachedFile", path: cachedFile.path, error: error)
          }
        }
      }
    }

    if let blob = readPendingBlobFromSqlite(attachmentId: attachmentId) {
      let headers: [String: String] = [
        "Content-Type": blob.mimeType,
        "Content-Length": "\(blob.data.count)",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "no-store"
      ]
      finishWithDataResponse(task: task, url: url, status: 200, headers: headers, data: headOnly ? Data() : blob.data)
      return
    }

    finishWithErrorResponse(task: task, url: url, status: 404, message: "Attachment not cached locally")
  }

  private func readPendingBlobFromSqlite(attachmentId: String) -> (mimeType: String, data: Data)? {
    return sqliteQueue.sync {
      guard let dbPath = self.sqliteDbPath, !dbPath.isEmpty else {
        return nil
      }
      var db: OpaquePointer?
      guard sqlite3_open_v2(dbPath, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK, let handle = db else {
        return nil
      }
      defer { sqlite3_close(handle) }
      sqlite3_busy_timeout(handle, 3000)

      var stmt: OpaquePointer?
      let sql = "SELECT mime_type, bytes_blob FROM local_pending_blobs WHERE attachment_id = ? LIMIT 1"
      guard sqlite3_prepare_v2(handle, sql, -1, &stmt, nil) == SQLITE_OK, let query = stmt else {
        return nil
      }
      defer { sqlite3_finalize(query) }

      let bindResult = attachmentId.withCString { ptr in
        sqlite3_bind_text(query, 1, ptr, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
      }
      guard bindResult == SQLITE_OK else {
        return nil
      }
      guard sqlite3_step(query) == SQLITE_ROW else {
        return nil
      }

      let mimePtr = sqlite3_column_text(query, 0)
      let mimeType = mimePtr != nil ? String(cString: mimePtr!) : "application/octet-stream"
      guard let blobPtr = sqlite3_column_blob(query, 1) else {
        return nil
      }
      let byteCount = Int(sqlite3_column_bytes(query, 1))
      let data = Data(bytes: blobPtr, count: max(0, byteCount))
      return (mimeType, data)
    }
  }

  private func finishWithDataResponse(
    task: WKURLSchemeTask,
    url: URL,
    status: Int,
    headers: [String: String],
    data: Data
  ) {
    guard let response = HTTPURLResponse(
      url: url,
      statusCode: status,
      httpVersion: "HTTP/1.1",
      headerFields: headers
    ) else {
      task.didFailWithError(NSError(domain: "InkadeOfflineShell", code: status))
      return
    }
    task.didReceive(response)
    if !data.isEmpty {
      task.didReceive(data)
    }
    task.didFinish()
  }

  private func finishWithErrorResponse(
    task: WKURLSchemeTask,
    url: URL?,
    status: Int,
    message: String
  ) {
    let targetURL = url ?? URL(string: "\(inkadeOfflineScheme)://\(inkadeOfflineHost)/")!
    let data = Data(message.utf8)
    let headers: [String: String] = [
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": "\(data.count)",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "no-store"
    ]
    finishWithDataResponse(task: task, url: targetURL, status: status, headers: headers, data: data)
  }

  public static func createConfiguredWebViewConfiguration() -> WKWebViewConfiguration {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = WKWebsiteDataStore.default()
    config.setURLSchemeHandler(InkadeOfflineSchemeHandler.shared, forURLScheme: inkadeOfflineScheme)
    return config
  }

  public static func loadBundledShell(into webView: WKWebView, path: String = "/index.html") {
    let safePath = path.hasPrefix("/") ? path : "/\(path)"
    if let url = URL(string: "\(inkadeOfflineScheme)://\(inkadeOfflineHost)\(safePath)") {
      webView.load(URLRequest(url: url))
    }
  }
}

public class InkadeOfflineShellModule: Module {
  private let shareStagingLock = NSLock()

  private func isValidShareHandle(_ handle: String) -> Bool {
    guard let regex = shareHandleRegex else { return false }
    let range = NSRange(location: 0, length: handle.utf16.count)
    return regex.firstMatch(in: handle, options: [], range: range) != nil
  }

  private func shareStagingDirectory() -> URL? {
    if let groupUrl = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: inkadeAppGroupId
    ) {
      return groupUrl.appendingPathComponent(inkadeShareStagingDirName, isDirectory: true)
    }
    return FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
      .appendingPathComponent(inkadeShareStagingDirName, isDirectory: true)
  }

  private func resolveStagedShareURL(handle: String) -> URL? {
    guard isValidShareHandle(handle), let root = shareStagingDirectory() else {
      return nil
    }
    let canonicalRoot = root.resolvingSymlinksInPath().standardizedFileURL.path
    let prefix = canonicalRoot.hasSuffix("/") ? canonicalRoot : canonicalRoot + "/"
    let candidate = root.appendingPathComponent("\(handle).json").resolvingSymlinksInPath().standardizedFileURL
    guard candidate.path.hasPrefix(prefix) else {
      return nil
    }
    return candidate
  }

  private func widgetUserDefaults() -> UserDefaults? {
    return UserDefaults(suiteName: inkadeAppGroupId)
  }

  private func reloadAllWidgetTimelines() -> Bool {
    #if canImport(WidgetKit)
    if #available(iOS 14.0, *) {
      WidgetCenter.shared.reloadAllTimelines()
      return true
    }
    #endif
    return false
  }

  private func readJsonObject(at fileURL: URL, operation: String) throws -> (Data, [String: Any])? {
    let data: Data
    do {
      data = try Data(contentsOf: fileURL)
    } catch let error as NSError {
      if isFileNotFoundError(error) {
        return nil
      }
      logNativeError("\(operation).readFile", path: fileURL.path, error: error)
      throw wrapNativeError(code: 500, operation: "\(operation).readFile", underlying: error)
    }
    do {
      let decoded = try JSONSerialization.jsonObject(with: data)
      guard let obj = decoded as? [String: Any] else {
        throw NSError(
          domain: "InkadeOfflineShell",
          code: 422,
          userInfo: [NSLocalizedDescriptionKey: "\(operation) expected JSON object"]
        )
      }
      return (data, obj)
    } catch let error as NSError {
      logNativeError("\(operation).parseJson", path: fileURL.path, error: error)
      throw wrapNativeError(code: 422, operation: "\(operation).parseJson", underlying: error)
    }
  }

  private func removeFileIfPresent(at fileURL: URL, operation: String) -> Bool {
    do {
      try FileManager.default.removeItem(at: fileURL)
      return true
    } catch let error as NSError {
      if !isFileNotFoundError(error) {
        logNativeError(operation, path: fileURL.path, error: error)
      }
      return false
    }
  }

  public func definition() -> ModuleDefinition {
    Name("InkadeOfflineShellModule")

    Function("getRandomBytesBase64") { (size: Int) -> String in
      guard size >= 1 && size <= 65536 else {
        throw NSError(
          domain: "InkadeOfflineShell",
          code: 400,
          userInfo: [NSLocalizedDescriptionKey: "Random byte size must be between 1 and 65536"]
        )
      }
      var bytes = [UInt8](repeating: 0, count: size)
      let status = SecRandomCopyBytes(kSecRandomDefault, size, &bytes)
      guard status == errSecSuccess else {
        throw NSError(
          domain: "InkadeOfflineShell",
          code: Int(status),
          userInfo: [NSLocalizedDescriptionKey: "SecRandomCopyBytes failed with status \(status)"]
        )
      }
      return Data(bytes).base64EncodedString()
    }

    AsyncFunction("hasBundledWebDist") { () -> Bool in
      return InkadeOfflineSchemeHandler.shared.webDistRootURL() != nil
    }

    AsyncFunction("configure") { (config: [String: Any]) in
      let attachmentsDir = config["attachmentsDir"] as? String
      let sqliteDbPath = config["sqliteDbPath"] as? String
      InkadeOfflineSchemeHandler.shared.configure(
        attachmentsDirPath: attachmentsDir,
        sqliteDbPath: sqliteDbPath
      )
    }

    AsyncFunction("releaseSqliteDbPath") { () -> Void in
      InkadeOfflineSchemeHandler.shared.releaseSqliteDbPath()
    }

    AsyncFunction("verifyDatabaseFilesRemoved") { (dbNameOrPath: String) -> [String] in
      let defaultDir = self.appContext?.config.documentDirectory?.appendingPathComponent("SQLite").standardized.path
      return try InkadeOfflineSchemeHandler.shared.verifyDatabaseFilesRemoved(
        dbNameOrPath: dbNameOrPath,
        defaultDir: defaultDir
      )
    }

    AsyncFunction("readStagedShareIntent") { (handle: String) -> String? in
      self.shareStagingLock.lock()
      defer { self.shareStagingLock.unlock() }
      guard let fileURL = self.resolveStagedShareURL(handle: handle),
            FileManager.default.fileExists(atPath: fileURL.path) else {
        return nil
      }
      guard let (data, obj) = try self.readJsonObject(
        at: fileURL,
        operation: "readStagedShareIntent"
      ) else {
        return nil
      }
      if (obj["consumed"] as? Bool) == true {
        return nil
      }
      let nowMs = Date().timeIntervalSince1970 * 1000
      let createdAt = (obj["createdAt"] as? NSNumber)?.doubleValue ?? 0
      if createdAt <= 0 || nowMs - createdAt > inkadeShareStagingTtlMs {
        _ = self.removeFileIfPresent(at: fileURL, operation: "readStagedShareIntent.removeExpired")
        return nil
      }
      return String(data: data, encoding: .utf8)
    }

    AsyncFunction("readStagedShareAttachmentBase64") { (handle: String, name: String) -> String? in
      self.shareStagingLock.lock()
      defer { self.shareStagingLock.unlock() }
      guard self.isValidShareHandle(handle),
            !name.contains(".."),
            let nameRegex = shareAttachmentBasenameRegex,
            nameRegex.firstMatch(in: name, options: [], range: NSRange(location: 0, length: name.utf16.count)) != nil,
            let dir = self.shareStagingDirectory(),
            let jsonURL = self.resolveStagedShareURL(handle: handle),
            FileManager.default.fileExists(atPath: jsonURL.path) else {
        return nil
      }
      guard let (_, obj) = try self.readJsonObject(
        at: jsonURL,
        operation: "readStagedShareAttachmentBase64"
      ) else {
        return nil
      }
      if (obj["consumed"] as? Bool) == true {
        return nil
      }
      let nowMs = Date().timeIntervalSince1970 * 1000
      let createdAt = (obj["createdAt"] as? NSNumber)?.doubleValue ?? 0
      if createdAt <= 0 || nowMs - createdAt > inkadeShareStagingTtlMs {
        _ = self.removeFileIfPresent(
          at: jsonURL,
          operation: "readStagedShareAttachmentBase64.removeExpired"
        )
        return nil
      }
      guard let attachment = obj["attachment"] as? [String: Any],
            let attachmentUri = attachment["uri"] as? String,
            !attachmentUri.isEmpty,
            !attachmentUri.contains(".."),
            let uriRegex = shareAttachmentBasenameRegex,
            uriRegex.firstMatch(in: attachmentUri, options: [], range: NSRange(location: 0, length: attachmentUri.utf16.count)) != nil else {
        return nil
      }
      let attachmentName = attachment["name"] as? String
      let matchesUri = name == attachmentUri
      let matchesName = attachmentName != nil && name == attachmentName
      guard matchesUri || matchesName else {
        return nil
      }
      let canonicalRoot = dir.resolvingSymlinksInPath().standardizedFileURL.path
      let prefix = canonicalRoot.hasSuffix("/") ? canonicalRoot : canonicalRoot + "/"
      let fileURL = dir.appendingPathComponent(attachmentUri).resolvingSymlinksInPath().standardizedFileURL
      guard fileURL.path.hasPrefix(prefix),
            FileManager.default.fileExists(atPath: fileURL.path) else {
        return nil
      }
      let data: Data
      do {
        data = try Data(contentsOf: fileURL)
      } catch let error as NSError {
        if isFileNotFoundError(error) {
          return nil
        }
        logNativeError("readStagedShareAttachmentBase64.readAttachment", path: fileURL.path, error: error)
        throw wrapNativeError(
          code: 500,
          operation: "readStagedShareAttachmentBase64.readAttachment",
          underlying: error
        )
      }
      guard data.count <= 10 * 1024 * 1024 else {
        return nil
      }
      return data.base64EncodedString()
    }

    AsyncFunction("consumeStagedShareIntent") { (handle: String) -> Bool in
      self.shareStagingLock.lock()
      defer { self.shareStagingLock.unlock() }
      guard let fileURL = self.resolveStagedShareURL(handle: handle),
            FileManager.default.fileExists(atPath: fileURL.path) else {
        return false
      }
      guard let (_, loadedObj) = try self.readJsonObject(
        at: fileURL,
        operation: "consumeStagedShareIntent"
      ) else {
        return false
      }
      var obj = loadedObj
      if (obj["consumed"] as? Bool) == true {
        return false
      }
      obj["consumed"] = true
      obj["consumedAt"] = Int64(Date().timeIntervalSince1970 * 1000)
      let updated: Data
      do {
        updated = try JSONSerialization.data(withJSONObject: obj, options: [])
      } catch let error as NSError {
        logNativeError("consumeStagedShareIntent.serializeJson", path: fileURL.path, error: error)
        throw wrapNativeError(
          code: 500,
          operation: "consumeStagedShareIntent.serializeJson",
          underlying: error
        )
      }
      do {
        try updated.write(to: fileURL, options: .atomic)
        return true
      } catch let error as NSError {
        logNativeError("consumeStagedShareIntent.writeFile", path: fileURL.path, error: error)
        throw wrapNativeError(
          code: 500,
          operation: "consumeStagedShareIntent.writeFile",
          underlying: error
        )
      }
    }

    AsyncFunction("purgeStagedShareIntents") { () -> Int in
      self.shareStagingLock.lock()
      defer { self.shareStagingLock.unlock() }
      guard let dir = self.shareStagingDirectory() else {
        return 0
      }
      let items: [URL]
      do {
        items = try FileManager.default.contentsOfDirectory(
          at: dir,
          includingPropertiesForKeys: nil
        )
      } catch let error as NSError {
        if isFileNotFoundError(error) {
          return 0
        }
        logNativeError("purgeStagedShareIntents.listDirectory", path: dir.path, error: error)
        throw wrapNativeError(
          code: 500,
          operation: "purgeStagedShareIntents.listDirectory",
          underlying: error
        )
      }
      var removed = 0
      for item in items {
        if self.removeFileIfPresent(at: item, operation: "purgeStagedShareIntents.removeItem") {
          removed += 1
        }
      }
      return removed
    }

    AsyncFunction("writeWidgetSnapshot") { (snapshotJson: String) -> Bool in
      guard let defaults = self.widgetUserDefaults() else {
        return false
      }
      defaults.set(snapshotJson, forKey: inkadeWidgetSnapshotKey)
      defaults.synchronize()
      _ = self.reloadAllWidgetTimelines()
      return true
    }

    AsyncFunction("clearWidgetSnapshot") { () -> Bool in
      guard let defaults = self.widgetUserDefaults() else {
        return false
      }
      defaults.removeObject(forKey: inkadeWidgetSnapshotKey)
      defaults.synchronize()
      _ = self.reloadAllWidgetTimelines()
      return true
    }

    AsyncFunction("reloadWidgets") { () -> Bool in
      return self.reloadAllWidgetTimelines()
    }

    AsyncFunction("clearWebViewStorage") { (promise: Promise) in
      DispatchQueue.main.async {
        let dataStore = WKWebsiteDataStore.default()
        let allTypes = WKWebsiteDataStore.allWebsiteDataTypes()
        dataStore.removeData(ofTypes: allTypes, modifiedSince: .distantPast) {
          if let cookies = HTTPCookieStorage.shared.cookies {
            for cookie in cookies {
              HTTPCookieStorage.shared.deleteCookie(cookie)
            }
          }
          promise.resolve(true)
        }
      }
    }

    AsyncFunction("performHttpRequest") { (input: [String: Any], promise: Promise) in
      guard let urlString = input["url"] as? String,
            let url = URL(string: urlString),
            let scheme = url.scheme?.lowercased(),
            scheme == "http" || scheme == "https" else {
        promise.reject("ERR_INVALID_URL", "Expected http:// or https:// URL")
        return
      }

      let method = (input["method"] as? String ?? "GET").uppercased()
      let timeoutMs = (input["timeoutMs"] as? Double) ?? 8000.0
      var request = URLRequest(url: url)
      request.httpMethod = method
      request.timeoutInterval = max(1.0, timeoutMs / 1000.0)

      if let headers = input["headers"] as? [String: String] {
        for (key, value) in headers {
          request.setValue(value, forHTTPHeaderField: key)
        }
      }

      // Attach request body directly as Data (never httpBodyStream) to avoid body drops.
      if let bodyBase64 = input["bodyBase64"] as? String, !bodyBase64.isEmpty {
        guard let bodyData = Data(base64Encoded: bodyBase64) else {
          promise.reject("ERR_INVALID_BODY", "Invalid base64 request body")
          return
        }
        request.httpBody = bodyData
      }

      let delegate = BoundedHttpRequestDelegate(maxBytes: maxNativeHttpResponseBytes, promise: promise)
      let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
      delegate.bindSession(session)
      let task = session.dataTask(with: request)
      task.resume()
    }
  }
}

private final class BoundedHttpRequestDelegate: NSObject, URLSessionDataDelegate {
  private let maxBytes: Int
  private let promise: Promise
  private var session: URLSession?
  private var httpResponse: HTTPURLResponse?
  private var buffer = Data()
  private var settled = false

  init(maxBytes: Int, promise: Promise) {
    self.maxBytes = maxBytes
    self.promise = promise
  }

  func bindSession(_ session: URLSession) {
    self.session = session
  }

  private func finishWithError(code: String, message: String) {
    guard !settled else { return }
    settled = true
    promise.reject(code, message)
    session?.invalidateAndCancel()
    session = nil
  }

  func urlSession(
    _ session: URLSession,
    dataTask: URLSessionDataTask,
    didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard let httpResp = response as? HTTPURLResponse else {
      completionHandler(.cancel)
      finishWithError(code: "ERR_INVALID_RESPONSE", message: "Expected HTTPURLResponse")
      return
    }
    if httpResp.expectedContentLength > Int64(maxBytes) {
      completionHandler(.cancel)
      finishWithError(
        code: "ERR_RESPONSE_TOO_LARGE",
        message: "Native HTTP response exceeds \(maxBytes) byte limit"
      )
      return
    }
    self.httpResponse = httpResp
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard !settled else { return }
    if buffer.count + data.count > maxBytes {
      dataTask.cancel()
      finishWithError(
        code: "ERR_RESPONSE_TOO_LARGE",
        message: "Native HTTP response exceeds \(maxBytes) byte limit"
      )
      return
    }
    buffer.append(data)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard !settled else { return }
    if let error = error {
      finishWithError(code: "ERR_NETWORK", message: error.localizedDescription)
      return
    }
    guard let httpResp = httpResponse else {
      finishWithError(code: "ERR_INVALID_RESPONSE", message: "Expected HTTPURLResponse")
      return
    }
    settled = true
    var normalizedHeaders: [String: String] = [:]
    for (k, v) in httpResp.allHeaderFields {
      if let keyStr = k as? String, let valStr = v as? String {
        normalizedHeaders[keyStr.lowercased()] = valStr
      }
    }
    promise.resolve([
      "status": httpResp.statusCode,
      "headers": normalizedHeaders,
      "bodyBase64": buffer.base64EncodedString()
    ])
    session.finishTasksAndInvalidate()
    self.session = nil
  }
}
