package app.inkade.mobile

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStoreOwner
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Headers.Companion.toHeaders
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.URLDecoder
import java.security.SecureRandom
import java.util.concurrent.TimeUnit

private const val OFFLINE_SHELL_ANDROID_HOST = "appassets.androidplatform.net"
private const val MAX_NATIVE_HTTP_RESPONSE_BYTES = 16 * 1024 * 1024
private const val SHARE_STAGING_DIR_NAME = "inkade-share-staging"
private const val SHARE_STAGING_TTL_MS = 24L * 60L * 60L * 1000L
private const val WIDGET_PREFS_NAME = "inkade_widget_snapshot"
private const val WIDGET_SNAPSHOT_KEY = "snapshot_json"
private val SHARE_HANDLE_REGEX = Regex("^[A-Za-z0-9_-]{8,64}$")
private val SHARE_ATTACHMENT_BASENAME_REGEX = Regex("^[A-Za-z0-9._-]{1,255}$")
private val ATTACHMENT_DOWNLOAD_REGEX = Regex("^/api/v1/attachments/([A-Za-z0-9_-]+)/download$")

private fun mimeTypeForPath(path: String): String {
  val lower = path.lowercase()
  return when {
    lower.endsWith(".html") || lower.endsWith(".htm") -> "text/html; charset=utf-8"
    lower.endsWith(".js") || lower.endsWith(".mjs") -> "application/javascript; charset=utf-8"
    lower.endsWith(".css") -> "text/css; charset=utf-8"
    lower.endsWith(".json") || lower.endsWith(".webmanifest") || lower.endsWith(".map") -> "application/json; charset=utf-8"
    lower.endsWith(".txt") -> "text/plain; charset=utf-8"
    lower.endsWith(".svg") -> "image/svg+xml; charset=utf-8"
    lower.endsWith(".png") -> "image/png"
    lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
    lower.endsWith(".webp") -> "image/webp"
    lower.endsWith(".gif") -> "image/gif"
    lower.endsWith(".ico") -> "image/x-icon"
    lower.endsWith(".woff2") -> "font/woff2"
    lower.endsWith(".woff") -> "font/woff"
    lower.endsWith(".ttf") -> "font/ttf"
    lower.endsWith(".otf") -> "font/otf"
    lower.endsWith(".wasm") -> "application/wasm"
    lower.endsWith(".pdf") -> "application/pdf"
    else -> "application/octet-stream"
  }
}

private fun isAllowedOfflinePath(rawPath: String): Boolean {
  if (rawPath.isEmpty() || rawPath.contains("\\") || rawPath.contains("\u0000")) {
    return false
  }
  if (!rawPath.startsWith("/") || rawPath.startsWith("//")) {
    return false
  }
  for (seg in rawPath.split('/')) {
    val decoded = runCatching { URLDecoder.decode(seg, "UTF-8") }.getOrNull() ?: return false
    val decodedTwice = runCatching { URLDecoder.decode(decoded, "UTF-8") }.getOrNull() ?: return false
    if (
      seg == "." || seg == ".." ||
      decoded == "." || decoded == ".." ||
      decodedTwice == "." || decodedTwice == ".." ||
      decoded.contains('/') || decoded.contains('\\') ||
      decodedTwice.contains('/') || decodedTwice.contains('\\')
    ) {
      return false
    }
  }
  val decodedPath = runCatching { URLDecoder.decode(rawPath, "UTF-8") }.getOrElse { rawPath }
  if (decodedPath == "/api" || decodedPath.startsWith("/api/")) {
    return ATTACHMENT_DOWNLOAD_REGEX.matches(decodedPath)
  }
  return true
}

class InkadeOfflineAssetHandler(private val context: Context) {
  companion object {
    @Volatile private var sharedInstance: InkadeOfflineAssetHandler? = null

    fun getInstance(context: Context): InkadeOfflineAssetHandler {
      return sharedInstance ?: synchronized(this) {
        sharedInstance ?: InkadeOfflineAssetHandler(context.applicationContext).also { sharedInstance = it }
      }
    }
  }

  private val sqliteDbLock = Any()
  @Volatile private var attachmentsDir: File? = null
  private var sqliteDbPath: String? = null

  fun configure(attachmentsDirPath: String?, sqliteDbPathValue: String?) {
    if (!attachmentsDirPath.isNullOrBlank()) {
      attachmentsDir = File(attachmentsDirPath)
    }
    if (!sqliteDbPathValue.isNullOrBlank()) {
      synchronized(sqliteDbLock) {
        sqliteDbPath = sqliteDbPathValue
      }
    }
  }

  fun releaseSqliteDbPath() {
    synchronized(sqliteDbLock) {
      sqliteDbPath = null
    }
  }

  fun verifyDatabaseFilesRemoved(dbNameOrPath: String): List<String> {
    val trimmed = dbNameOrPath.trim()
    if (trimmed.isEmpty()) return emptyList()
    val sqliteRoot = File(context.filesDir.canonicalFile, "SQLite").canonicalFile
    val sqlitePrefix = sqliteRoot.path.let { if (it.endsWith(File.separator)) it else it + File.separator }
    val rawFile = when {
      trimmed.startsWith("file:") -> {
        val parsedPath = runCatching { Uri.parse(trimmed).path }.getOrNull()
        if (parsedPath.isNullOrBlank()) throw SecurityException("Database URI missing path")
        File(parsedPath)
      }
      trimmed.contains(File.separatorChar) -> File(trimmed)
      else -> File(sqliteRoot, trimmed)
    }
    val dbFile = rawFile.canonicalFile
    if (!dbFile.path.startsWith(sqlitePrefix)) {
      throw SecurityException("Database path escapes SQLite directory")
    }
    val remaining = mutableListOf<String>()
    val candidates = listOf(dbFile, File(dbFile.path + "-wal"), File(dbFile.path + "-shm"))
    for (candidate in candidates) {
      val canonicalCandidate = candidate.canonicalFile
      if (!canonicalCandidate.path.startsWith(sqlitePrefix)) {
        throw SecurityException("Database sidecar path escapes SQLite directory")
      }
      if (canonicalCandidate.exists()) {
        if (canonicalCandidate != dbFile) {
          runCatching { canonicalCandidate.delete() }
        }
        if (canonicalCandidate.exists()) {
          remaining.add(canonicalCandidate.path)
        }
      }
    }
    return remaining
  }

  fun hasBundledWebDist(): Boolean {
    return runCatching {
      context.assets.open("web-dist/index.html").use { true }
    }.getOrDefault(false)
  }

  private fun openWebDistAsset(relativePath: String): InputStream? {
    val clean = relativePath.trimStart('/')
    if (clean.isEmpty() || clean.contains("..") || clean.contains('\\') || clean.contains('\u0000')) {
      return null
    }
    return runCatching {
      context.assets.open("web-dist/$clean")
    }.getOrNull()
  }

  fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? {
    val url = request.url
    if (url.scheme?.lowercase() != "https" || url.host?.lowercase() != OFFLINE_SHELL_ANDROID_HOST) {
      return null
    }

    val method = request.method.uppercase()
    if (method != "GET" && method != "HEAD") {
      return buildErrorResponse(405, "Method Not Allowed", "Method Not Allowed")
    }

    val rawPath = url.path?.takeIf { it.isNotEmpty() } ?: "/"
    if (!isAllowedOfflinePath(rawPath)) {
      return buildErrorResponse(403, "Forbidden", "Forbidden offline shell path")
    }

    val attachmentMatch = ATTACHMENT_DOWNLOAD_REGEX.matchEntire(rawPath)
    if (attachmentMatch != null) {
      val attachmentId = attachmentMatch.groupValues[1]
      return serveAttachment(attachmentId, method == "HEAD")
    }

    val cleanSegment = rawPath.removePrefix("/").trimEnd('/')
    val assetRelativePath = if (cleanSegment.isEmpty()) "index.html" else cleanSegment
    val directStream = openWebDistAsset(assetRelativePath)
    if (directStream != null) {
      return buildWebDistResponse(
        stream = directStream,
        assetPath = assetRelativePath,
        isIndex = assetRelativePath == "index.html",
        headOnly = method == "HEAD"
      )
    }

    val hasExtension = assetRelativePath.substringAfterLast('/', "").contains('.')
    if (hasExtension) {
      return buildErrorResponse(404, "Not Found", "Static asset not found")
    }

    val indexStream = openWebDistAsset("index.html")
      ?: return buildErrorResponse(404, "Not Found", "Bundled web-dist missing")
    return buildWebDistResponse(
      stream = indexStream,
      assetPath = "index.html",
      isIndex = true,
      headOnly = method == "HEAD"
    )
  }

  private fun serveAttachment(attachmentId: String, headOnly: Boolean): WebResourceResponse {
    val dir = attachmentsDir
    if (dir != null) {
      val canonicalRoot = dir.canonicalFile
      val target = File(dir, attachmentId).canonicalFile
      if (target.path.startsWith(canonicalRoot.path + File.separator) && target.isFile) {
        val bytes = target.readBytes()
        return buildAttachmentResponse("application/octet-stream", bytes, headOnly)
      }
    }

    val blob = synchronized(sqliteDbLock) {
      val dbPath = sqliteDbPath
      if (!dbPath.isNullOrBlank()) {
        readPendingBlobFromSqlite(dbPath, attachmentId)
      } else {
        null
      }
    }
    if (blob != null) {
      return buildAttachmentResponse(blob.first, blob.second, headOnly)
    }

    return buildErrorResponse(404, "Not Found", "Attachment not cached locally")
  }

  private fun readPendingBlobFromSqlite(dbPath: String, attachmentId: String): Pair<String, ByteArray>? {
    synchronized(sqliteDbLock) {
      return runCatching {
        SQLiteDatabase.openDatabase(dbPath, null, SQLiteDatabase.OPEN_READONLY).use { db ->
          db.rawQuery(
            "SELECT mime_type, bytes_blob FROM local_pending_blobs WHERE attachment_id = ? LIMIT 1",
            arrayOf(attachmentId)
          ).use { cursor ->
            if (!cursor.moveToFirst()) return@use null
            val mimeType = cursor.getString(0) ?: "application/octet-stream"
            val bytes = cursor.getBlob(1) ?: ByteArray(0)
            Pair(mimeType, bytes)
          }
        }
      }.getOrNull()
    }
  }

  private fun ensureRootBaseTag(rawHtml: String): String {
    if (Regex("<base\\b", RegexOption.IGNORE_CASE).containsMatchIn(rawHtml)) {
      return rawHtml
    }
    val headMatch = Regex("<head[^>]*>", RegexOption.IGNORE_CASE).find(rawHtml)
    if (headMatch != null) {
      val insertAt = headMatch.range.last + 1
      return rawHtml.substring(0, insertAt) + "<base href=\"/\" />" + rawHtml.substring(insertAt)
    }
    return "<base href=\"/\" />$rawHtml"
  }

  private fun buildWebDistResponse(
    stream: InputStream,
    assetPath: String,
    isIndex: Boolean,
    headOnly: Boolean
  ): WebResourceResponse {
    val fullMime = mimeTypeForPath(assetPath)
    val baseMime = fullMime.substringBefore(';').trim()
    val encoding = if (fullMime.contains("charset=utf-8", ignoreCase = true)) "utf-8" else null
    val headers = mapOf(
      "X-Content-Type-Options" to "nosniff",
      "Cache-Control" to if (isIndex) "no-cache" else "public, max-age=31536000, immutable"
    )
    val bodyStream = if (headOnly) {
      runCatching { stream.close() }
      ByteArrayInputStream(ByteArray(0))
    } else if (isIndex) {
      val htmlBytes = stream.use { it.readBytes() }
      val patchedHtml = ensureRootBaseTag(String(htmlBytes, Charsets.UTF_8))
      ByteArrayInputStream(patchedHtml.toByteArray(Charsets.UTF_8))
    } else {
      stream
    }
    return WebResourceResponse(baseMime, encoding, 200, "OK", headers, bodyStream)
  }

  private fun buildAttachmentResponse(mimeType: String, bytes: ByteArray, headOnly: Boolean): WebResourceResponse {
    val headers = mapOf(
      "X-Content-Type-Options" to "nosniff",
      "Content-Security-Policy" to "default-src 'none'; sandbox",
      "Cache-Control" to "no-store",
      "Content-Length" to bytes.size.toString()
    )
    val baseMime = mimeType.substringBefore(';').trim().ifEmpty { "application/octet-stream" }
    val bodyStream = ByteArrayInputStream(if (headOnly) ByteArray(0) else bytes)
    return WebResourceResponse(baseMime, null, 200, "OK", headers, bodyStream)
  }

  private fun buildErrorResponse(status: Int, reason: String, message: String): WebResourceResponse {
    val bytes = message.toByteArray(Charsets.UTF_8)
    val headers = mapOf(
      "X-Content-Type-Options" to "nosniff",
      "Content-Security-Policy" to "default-src 'none'; sandbox",
      "Cache-Control" to "no-store"
    )
    return WebResourceResponse("text/plain", "utf-8", status, reason, headers, ByteArrayInputStream(bytes))
  }
}

// Survives configuration changes, not a finished task or process death. No saved state or user data.
class InkadeActivityLineage : ViewModel() {
  val id = java.util.UUID.randomUUID().toString()
}

class InkadeOfflineShellModule : Module() {
  private val sharedHttpClient: OkHttpClient by lazy { OkHttpClient() }
  private val secureRandom: SecureRandom by lazy { SecureRandom() }
  private val shareStagingLock = Any()

  private fun getAppContext(): Context {
    return (appContext.reactContext ?: throw IllegalStateException("React context unavailable")).applicationContext
  }

  private fun resolveStagedShareFile(ctx: Context, handle: String): File? {
    if (!SHARE_HANDLE_REGEX.matches(handle)) {
      return null
    }
    val root = File(ctx.cacheDir.canonicalFile, SHARE_STAGING_DIR_NAME).canonicalFile
    val rootPrefix = if (root.path.endsWith(File.separator)) root.path else root.path + File.separator
    val target = File(root, "$handle.json").canonicalFile
    if (!target.path.startsWith(rootPrefix)) {
      throw SecurityException("Share handle path escapes staging directory")
    }
    return target
  }

  private fun broadcastWidgetReload(ctx: Context): Boolean {
    return runCatching {
      val providerClass = Class.forName("${ctx.packageName}.InkadeTodayWidgetProvider")
      val manager = AppWidgetManager.getInstance(ctx)
      val component = ComponentName(ctx, providerClass)
      val ids = manager.getAppWidgetIds(component)
      val intent = Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE).apply {
        this.component = component
        putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
      }
      ctx.sendBroadcast(intent)
      true
    }.getOrDefault(false)
  }

  private fun getOrCreateHandler(): InkadeOfflineAssetHandler {
    return InkadeOfflineAssetHandler.getInstance(getAppContext())
  }

  override fun definition() = ModuleDefinition {
    Name("InkadeOfflineShellModule")

    Function("getRandomBytesBase64") { size: Int ->
      if (size !in 1..65536) {
        throw IllegalArgumentException("Random byte size must be between 1 and 65536")
      }
      val bytes = ByteArray(size)
      secureRandom.nextBytes(bytes)
      Base64.encodeToString(bytes, Base64.NO_WRAP)
    }

    AsyncFunction("getActivityLineage") {
      val owner = appContext.currentActivity as? ViewModelStoreOwner
      owner?.let { ViewModelProvider(it)[InkadeActivityLineage::class.java].id }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("hasBundledWebDist") {
      getOrCreateHandler().hasBundledWebDist()
    }

    AsyncFunction("configure") { config: Map<String, Any?> ->
      getOrCreateHandler().configure(
        config["attachmentsDir"] as? String,
        config["sqliteDbPath"] as? String
      )
    }

    AsyncFunction("releaseSqliteDbPath") {
      getOrCreateHandler().releaseSqliteDbPath()
    }

    AsyncFunction("verifyDatabaseFilesRemoved") { dbNameOrPath: String ->
      getOrCreateHandler().verifyDatabaseFilesRemoved(dbNameOrPath)
    }

    AsyncFunction("readStagedShareIntent") { handle: String ->
      val ctx = getAppContext()
      synchronized(shareStagingLock) {
        val file = resolveStagedShareFile(ctx, handle) ?: return@synchronized null
        if (!file.isFile) return@synchronized null
        val nowMs = System.currentTimeMillis()
        if (nowMs - file.lastModified() > SHARE_STAGING_TTL_MS) {
          runCatching { file.delete() }
          return@synchronized null
        }
        val raw = runCatching { file.readText(Charsets.UTF_8) }.getOrNull() ?: return@synchronized null
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return@synchronized null
        if (obj.optBoolean("consumed", false)) return@synchronized null
        val createdAt = obj.optLong("createdAt", 0L)
        if (createdAt <= 0L || nowMs - createdAt > SHARE_STAGING_TTL_MS) {
          runCatching { file.delete() }
          return@synchronized null
        }
        raw
      }
    }

    AsyncFunction("readStagedShareAttachmentBase64") { handle: String, name: String ->
      val ctx = getAppContext()
      synchronized(shareStagingLock) {
        if (!SHARE_HANDLE_REGEX.matches(handle) || name.contains("..") || !SHARE_ATTACHMENT_BASENAME_REGEX.matches(name)) {
          return@synchronized null
        }
        val jsonFile = resolveStagedShareFile(ctx, handle) ?: return@synchronized null
        if (!jsonFile.isFile) return@synchronized null
        val raw = runCatching { jsonFile.readText(Charsets.UTF_8) }.getOrNull() ?: return@synchronized null
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return@synchronized null
        if (obj.optBoolean("consumed", false)) return@synchronized null
        val nowMs = System.currentTimeMillis()
        val createdAt = obj.optLong("createdAt", 0L)
        if (createdAt <= 0L || nowMs - createdAt > SHARE_STAGING_TTL_MS) {
          runCatching { jsonFile.delete() }
          return@synchronized null
        }
        val attachment = obj.optJSONObject("attachment") ?: return@synchronized null
        val attachmentUri = attachment.optString("uri").trim()
        if (attachmentUri.isEmpty() || attachmentUri.contains("..") || !SHARE_ATTACHMENT_BASENAME_REGEX.matches(attachmentUri)) {
          return@synchronized null
        }
        val attachmentName = attachment.optString("name").trim()
        if (name != attachmentUri && (attachmentName.isEmpty() || name != attachmentName)) {
          return@synchronized null
        }
        val root = File(ctx.cacheDir.canonicalFile, SHARE_STAGING_DIR_NAME).canonicalFile
        val rootPrefix = if (root.path.endsWith(File.separator)) root.path else root.path + File.separator
        val file = File(root, attachmentUri).canonicalFile
        if (!file.path.startsWith(rootPrefix) || !file.isFile || file.length() > 10L * 1024L * 1024L) {
          return@synchronized null
        }
        runCatching { Base64.encodeToString(file.readBytes(), Base64.NO_WRAP) }.getOrNull()
      }
    }

    AsyncFunction("consumeStagedShareIntent") { handle: String ->
      val ctx = getAppContext()
      synchronized(shareStagingLock) {
        val file = resolveStagedShareFile(ctx, handle) ?: return@synchronized false
        if (!file.isFile) return@synchronized false
        val raw = runCatching { file.readText(Charsets.UTF_8) }.getOrNull() ?: return@synchronized false
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return@synchronized false
        if (obj.optBoolean("consumed", false)) return@synchronized false
        obj.put("consumed", true)
        obj.put("consumedAt", System.currentTimeMillis())
        val tempFile = File(file.parentFile, "$handle.tmp")
        val updated = obj.toString()
        val ok = runCatching {
          tempFile.writeText(updated, Charsets.UTF_8)
          if (!tempFile.renameTo(file)) {
            file.writeText(updated, Charsets.UTF_8)
            runCatching { tempFile.delete() }
          }
          true
        }.getOrDefault(false)
        ok
      }
    }

    AsyncFunction("purgeStagedShareIntents") {
      val ctx = getAppContext()
      synchronized(shareStagingLock) {
        val root = File(ctx.cacheDir.canonicalFile, SHARE_STAGING_DIR_NAME).canonicalFile
        if (!root.exists()) return@synchronized 0
        var deleted = 0
        root.listFiles()?.forEach { child ->
          if (child.isFile && runCatching { child.delete() }.getOrDefault(false)) {
            deleted += 1
          }
        }
        deleted
      }
    }

    AsyncFunction("writeWidgetSnapshot") { snapshotJson: String ->
      val ctx = getAppContext()
      val prefs = ctx.getSharedPreferences(WIDGET_PREFS_NAME, Context.MODE_PRIVATE)
      val saved = prefs.edit().putString(WIDGET_SNAPSHOT_KEY, snapshotJson).commit()
      if (saved) broadcastWidgetReload(ctx)
      saved
    }

    AsyncFunction("clearWidgetSnapshot") {
      val ctx = getAppContext()
      val prefs = ctx.getSharedPreferences(WIDGET_PREFS_NAME, Context.MODE_PRIVATE)
      val cleared = prefs.edit().remove(WIDGET_SNAPSHOT_KEY).commit()
      broadcastWidgetReload(ctx)
      cleared
    }

    AsyncFunction("reloadWidgets") {
      broadcastWidgetReload(getAppContext())
    }

    AsyncFunction("clearWebViewStorage") { promise: Promise ->
      Handler(Looper.getMainLooper()).post {
        try {
          WebStorage.getInstance().deleteAllData()
          val cookieManager = CookieManager.getInstance()
          cookieManager.removeAllCookies {
            runCatching { cookieManager.flush() }
            promise.resolve(null)
          }
        } catch (err: Throwable) {
          promise.reject("ERR_WEBVIEW_CLEAR_FAILED", err.message ?: "Failed to clear WebView storage", err)
        }
      }
    }

    AsyncFunction("performHttpRequest") { input: Map<String, Any?>, promise: Promise ->
      val url = input["url"] as? String
      if (url.isNullOrBlank() || (!url.startsWith("http://") && !url.startsWith("https://"))) {
        promise.reject("ERR_INVALID_URL", "Expected http:// or https:// URL", null)
        return@AsyncFunction
      }

      val method = (input["method"] as? String ?: "GET").uppercase()
      val timeoutMs = ((input["timeoutMs"] as? Number)?.toLong() ?: 8000L).coerceAtLeast(1000L)
      val rawHeaders = input["headers"] as? Map<*, *>
      val headerMap = buildMap<String, String> {
        rawHeaders?.forEach { (k, v) ->
          if (k is String && v is String) put(k, v)
        }
      }

      val bodyBase64 = input["bodyBase64"] as? String
      val requestBody = if (!bodyBase64.isNullOrEmpty()) {
        val decoded = runCatching { Base64.decode(bodyBase64, Base64.DEFAULT) }.getOrNull()
        if (decoded == null) {
          promise.reject("ERR_INVALID_BODY", "Invalid base64 request body", null)
          return@AsyncFunction
        }
        val contentType = headerMap.entries
          .firstOrNull { it.key.equals("content-type", ignoreCase = true) }
          ?.value
          ?.toMediaTypeOrNull()
        decoded.toRequestBody(contentType)
      } else if (method == "POST" || method == "PUT" || method == "PATCH") {
        ByteArray(0).toRequestBody(null)
      } else {
        null
      }

      val client = sharedHttpClient.newBuilder()
        .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
        .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
        .writeTimeout(timeoutMs, TimeUnit.MILLISECONDS)
        .build()

      val req = Request.Builder()
        .url(url)
        .headers(headerMap.toHeaders())
        .method(method, requestBody)
        .build()

      client.newCall(req).enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) {
          promise.reject("ERR_NETWORK", e.message ?: "Native HTTP request failed", e)
        }

        override fun onResponse(call: Call, response: Response) {
          try {
            response.use { resp ->
              val contentLen = resp.header("Content-Length")?.toLongOrNull()
              if (contentLen != null && contentLen > MAX_NATIVE_HTTP_RESPONSE_BYTES.toLong()) {
                promise.reject(
                  "ERR_RESPONSE_TOO_LARGE",
                  "Native HTTP response exceeds $MAX_NATIVE_HTTP_RESPONSE_BYTES byte limit",
                  null
                )
                return
              }
              val respBytes = resp.body?.byteStream()?.use { stream ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                var total = 0
                while (true) {
                  val read = stream.read(buf)
                  if (read == -1) break
                  total += read
                  if (total > MAX_NATIVE_HTTP_RESPONSE_BYTES) {
                    promise.reject(
                      "ERR_RESPONSE_TOO_LARGE",
                      "Native HTTP response exceeds $MAX_NATIVE_HTTP_RESPONSE_BYTES byte limit",
                      null
                    )
                    return
                  }
                  out.write(buf, 0, read)
                }
                out.toByteArray()
              } ?: ByteArray(0)
              val respHeaders = buildMap<String, String> {
                for (i in 0 until resp.headers.size) {
                  put(resp.headers.name(i).lowercase(), resp.headers.value(i))
                }
              }
              promise.resolve(
                mapOf(
                  "status" to resp.code,
                  "headers" to respHeaders,
                  "bodyBase64" to Base64.encodeToString(respBytes, Base64.NO_WRAP)
                )
              )
            }
          } catch (err: Throwable) {
            promise.reject("ERR_NETWORK", err.message ?: "Native HTTP response read failed", err)
          }
        }
      })
    }
  }
}
