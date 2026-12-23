const { withMainActivity } = require("expo/config-plugins");

const LEGACY_SHARE_HELPER_COMMENT = "// @generated inkade-share-intent";
const SHARE_HELPER_COMMENT = "// @generated inkade-share-intent-v2";
const SHARE_STAGING_DIR_NAME = "inkade-share-staging";
const SHARE_STAGING_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_STAGED_TEXT_CHARS = 131072;
const MAX_STAGED_TITLE_CHARS = 512;
const MAX_STAGED_FILES = 64;
const MAX_STAGED_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function stripLegacyV1ShareBlock(source) {
  if (!source.includes(LEGACY_SHARE_HELPER_COMMENT)) {
    return source;
  }
  const blockPattern =
    /\n?\s*\/\/ @generated inkade-share-intent(?!-v2)[\s\S]*?(?=\n\s*override fun getMainComponentName\(\))/;
  let cleaned = source.replace(blockPattern, "");
  cleaned = cleaned.replace(
    /^[ \t]*normalizeShareIntent\(intent\)\?\.let\s*\{\s*setIntent\(it\)\s*\}\r?\n/gm,
    "",
  );
  return cleaned;
}

function replaceRequired(source, anchor, replacement, label) {
  if (!source.includes(anchor)) {
    throw new Error(`[with-android-share-intent] Missing anchor for ${label}: ${anchor}`);
  }
  const next = source.replace(anchor, replacement);
  if (next === source) {
    throw new Error(`[with-android-share-intent] Replacement produced no change for ${label}`);
  }
  return next;
}

function addImport(src, importLine) {
  if (src.includes(importLine)) return src;
  const packagePattern = /package\s+[^\n]+\n/;
  if (!packagePattern.test(src)) {
    throw new Error("[with-android-share-intent] Missing Kotlin package declaration");
  }
  const next = src.replace(packagePattern, (match) => `${match}${importLine}\n`);
  if (next === src) {
    throw new Error(`[with-android-share-intent] Failed to inject import: ${importLine}`);
  }
  return next;
}

/**
 * Pure Kotlin generator patching `MainActivity.kt` to persist incoming `ACTION_SEND` payloads
 * (`text/*`, `SpannedString` extras and safe single `content://` attachment URIs streamed into
 * an isolated private cache staging directory) and launch `inkade://capture?shareHandle=<handle>`
 * without putting body content in the deep-link URL query.
 */
function patchMainActivityForStagedShare(source) {
  if (source.includes(SHARE_HELPER_COMMENT)) {
    return source;
  }

  let contents = stripLegacyV1ShareBlock(source);
  const imports = [
    "import android.content.Intent",
    "import android.net.Uri",
    "import android.os.Build",
    "import android.provider.OpenableColumns",
    "import org.json.JSONObject",
    "import java.io.File",
    "import java.security.SecureRandom",
  ];
  for (const imp of imports) {
    contents = addImport(contents, imp);
  }

  const normalizeFn = `
  ${SHARE_HELPER_COMMENT}
  private fun truncateUtf16Safe(raw: String, maxChars: Int): String {
    if (raw.length <= maxChars) return raw
    var end = maxChars
    if (end > 0 && Character.isHighSurrogate(raw[end - 1])) {
      end -= 1
    }
    return raw.substring(0, end)
  }

  private fun deleteStagedShareEntry(jsonFile: File, dir: File) {
    val handle = jsonFile.name.removeSuffix(".json")
    runCatching {
      val obj = JSONObject(jsonFile.readText(Charsets.UTF_8))
      val uri = obj.optJSONObject("attachment")?.optString("uri").orEmpty()
      if (uri.isNotEmpty() && !uri.contains("..") && !uri.contains("/")) {
        File(dir, uri).delete()
      }
    }
    runCatching {
      dir.listFiles()?.forEach { child ->
        if (child.isFile && child.name.startsWith(handle + "_")) {
          child.delete()
        }
      }
    }
    runCatching { jsonFile.delete() }
  }

  private fun pruneStagedShareDir(dir: File, nowMs: Long) {
    val files = dir.listFiles() ?: return
    val ttlMs = ${SHARE_STAGING_TTL_MS}L
    val activeJson = mutableListOf<File>()
    for (file in files) {
      if (!file.isFile) continue
      if (file.name.endsWith(".tmp")) {
        runCatching { file.delete() }
        continue
      }
      val modifiedExpired = nowMs - file.lastModified() > ttlMs
      if (file.name.endsWith(".json")) {
        val createdAt = runCatching {
          JSONObject(file.readText(Charsets.UTF_8)).optLong("createdAt", 0L)
        }.getOrDefault(0L)
        val expired = modifiedExpired || createdAt <= 0L || nowMs - createdAt > ttlMs
        if (expired) {
          deleteStagedShareEntry(file, dir)
        } else {
          activeJson.add(file)
        }
      } else if (modifiedExpired) {
        runCatching { file.delete() }
      }
    }
    activeJson.sortBy { it.lastModified() }
    val overflow = activeJson.size - ${MAX_STAGED_FILES - 1}
    if (overflow > 0) {
      for (i in 0 until overflow) {
        deleteStagedShareEntry(activeJson[i], dir)
      }
    }
  }

  private fun resolveAttachmentExtension(mimeType: String, displayName: String): String {
    val fromName = displayName.substringAfterLast('.', "").lowercase().filter { it in 'a'..'z' || it in '0'..'9' }
    if (fromName.isNotEmpty() && fromName.length <= 10) return fromName
    return when (mimeType.lowercase().substringBefore(';').trim()) {
      "image/jpeg" -> "jpg"
      "image/png" -> "png"
      "image/webp" -> "webp"
      "image/gif" -> "gif"
      "application/pdf" -> "pdf"
      "text/plain" -> "txt"
      else -> "bin"
    }
  }

  private fun extractSafeStreamAttachment(
    incoming: Intent,
    mimeType: String,
    stagingDir: File,
    handle: String
  ): JSONObject? {
    val streamUri: Uri = runCatching {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        incoming.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        @Suppress("DEPRECATION")
        incoming.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
      }
    }.getOrNull() ?: return null
    if (streamUri.scheme?.lowercase() != "content") return null
    val authority = streamUri.authority?.lowercase()
    val ownPkg = packageName.lowercase()
    if (authority.isNullOrEmpty() || authority == ownPkg || authority.startsWith("$ownPkg.")) return null
    val resolvedType = runCatching { contentResolver.getType(streamUri) }.getOrNull() ?: mimeType
    val isSafeMime =
      resolvedType.startsWith("image/") ||
      resolvedType == "application/pdf" ||
      resolvedType.startsWith("text/") ||
      resolvedType == "application/octet-stream"
    if (!isSafeMime) return null
    var displayName = ""
    runCatching {
      contentResolver.query(streamUri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
          val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (idx >= 0) {
            displayName = truncateUtf16Safe(cursor.getString(idx).orEmpty().trim(), 255)
          }
        }
      }
    }
    val ext = resolveAttachmentExtension(resolvedType, displayName)
    val basename = truncateUtf16Safe(handle + "_att." + ext, 255)
    val targetFile = File(stagingDir, basename)
    val tempFile = File(stagingDir, basename + ".tmp")
    val maxBytes = ${MAX_STAGED_ATTACHMENT_BYTES}L
    val copied = runCatching {
      val input = contentResolver.openInputStream(streamUri) ?: return@runCatching false
      var total = 0L
      input.use { stream ->
        tempFile.outputStream().use { output ->
          val buf = ByteArray(16 * 1024)
          while (true) {
            val read = stream.read(buf)
            if (read == -1) break
            total += read
            if (total > maxBytes) {
              throw IllegalStateException("staged attachment exceeds max size")
            }
            output.write(buf, 0, read)
          }
        }
      }
      if (total <= 0L) {
        runCatching { tempFile.delete() }
        return@runCatching false
      }
      if (!tempFile.renameTo(targetFile)) {
        targetFile.writeBytes(tempFile.readBytes())
        runCatching { tempFile.delete() }
      }
      true
    }.getOrElse {
      runCatching { tempFile.delete() }
      false
    }
    if (!copied || !targetFile.isFile || targetFile.length() <= 0L) {
      runCatching { targetFile.delete() }
      return null
    }
    return JSONObject().apply {
      put("uri", basename)
      put("mimeType", resolvedType)
      if (displayName.isNotEmpty()) put("name", displayName)
    }
  }

  private fun generateShareHandle(): String {
    val bytes = ByteArray(16)
    SecureRandom().nextBytes(bytes)
    val hex = bytes.joinToString("") { "%02x".format(it) }
    return "shr_$hex"
  }

  private fun normalizeShareIntent(incoming: Intent?): Intent? {
    if (incoming == null || incoming.action != Intent.ACTION_SEND) return null
    val mimeType = incoming.type ?: return null
    val isText = mimeType.startsWith("text/")
    val isSupportedStream =
      mimeType.startsWith("image/") || mimeType == "application/pdf" || mimeType == "application/octet-stream"
    if (!isText && !isSupportedStream) return null

    // Prevent Binder TransactionTooLargeException and URL query leaks by staging to private cacheDir.
    val rawText = runCatching { incoming.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() }
      .getOrNull()?.trim().orEmpty()
    val sharedText = truncateUtf16Safe(rawText, ${MAX_STAGED_TEXT_CHARS})
    val rawSubject = runCatching { incoming.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString() }
      .getOrNull()?.trim().orEmpty()
    val sharedSubject = truncateUtf16Safe(rawSubject, ${MAX_STAGED_TITLE_CHARS})
    val extractedUrl = Regex("https?://[^\\\\s<>\\"'\\u0060]+", RegexOption.IGNORE_CASE).find(sharedText)?.value
      ?.trimEnd(')', ',', '.', ';', '!', '?')
      .orEmpty()
    val nowMs = System.currentTimeMillis()
    val stagingDir = File(cacheDir, "${SHARE_STAGING_DIR_NAME}").apply { mkdirs() }
    pruneStagedShareDir(stagingDir, nowMs)
    val handle = generateShareHandle()
    val attachmentObj = extractSafeStreamAttachment(incoming, mimeType, stagingDir, handle)
    if (sharedText.isEmpty() && sharedSubject.isEmpty() && extractedUrl.isEmpty() && attachmentObj == null) {
      return null
    }

    val payload = JSONObject().apply {
      put("handle", handle)
      put("text", sharedText)
      put("title", sharedSubject)
      put("url", extractedUrl)
      put("createdAt", nowMs)
      put("consumed", false)
      if (attachmentObj != null) put("attachment", attachmentObj)
    }

    val targetFile = File(stagingDir, "$handle.json")
    val tempFile = File(stagingDir, "$handle.tmp")
    val written = runCatching {
      tempFile.writeText(payload.toString(), Charsets.UTF_8)
      if (!tempFile.renameTo(targetFile)) {
        targetFile.writeText(payload.toString(), Charsets.UTF_8)
        runCatching { tempFile.delete() }
      }
      true
    }.getOrDefault(false)
    if (!written) {
      val attachmentUri = attachmentObj?.optString("uri").orEmpty()
      if (attachmentUri.isNotEmpty() && !attachmentUri.contains("..") && !attachmentUri.contains("/")) {
        runCatching { File(stagingDir, attachmentUri).delete() }
      }
      return null
    }

    val uri = Uri.Builder()
      .scheme("inkade")
      .authority("capture")
      .appendQueryParameter("shareHandle", handle)
      .build()

    return Intent(Intent.ACTION_VIEW, uri).apply {
      setClass(this@MainActivity, MainActivity::class.java)
      addFlags(incoming.flags)
    }
  }

  override fun onNewIntent(intent: Intent) {
    val normalized = normalizeShareIntent(intent) ?: intent
    setIntent(normalized)
    super.onNewIntent(normalized)
  }
`;

  contents = replaceRequired(
    contents,
    "    super.onCreate(null)",
    "    normalizeShareIntent(intent)?.let { setIntent(it) }\n    super.onCreate(null)",
    "onCreate super call",
  );

  contents = replaceRequired(
    contents,
    "  override fun getMainComponentName()",
    `${normalizeFn}\n  override fun getMainComponentName()`,
    "getMainComponentName",
  );

  return contents;
}

/**
 * Normalizes Android `ACTION_SEND` (`text/*`, `SpannedString` extras and safe single
 * image/PDF/file `content://` URI streamed into private staging) into an isolated private
 * staging file referenced by an opaque `inkade://capture?shareHandle=<handle>` link.
 */
function withAndroidShareIntent(config) {
  return withMainActivity(config, (mod) => {
    if (mod.modResults.language !== "kt") {
      return mod;
    }
    mod.modResults.contents = patchMainActivityForStagedShare(mod.modResults.contents);
    return mod;
  });
}

module.exports = withAndroidShareIntent;
module.exports.SHARE_HELPER_COMMENT = SHARE_HELPER_COMMENT;
module.exports.SHARE_STAGING_DIR_NAME = SHARE_STAGING_DIR_NAME;
module.exports.SHARE_STAGING_TTL_MS = SHARE_STAGING_TTL_MS;
module.exports.MAX_STAGED_TEXT_CHARS = MAX_STAGED_TEXT_CHARS;
module.exports.MAX_STAGED_FILES = MAX_STAGED_FILES;
module.exports.MAX_STAGED_ATTACHMENT_BYTES = MAX_STAGED_ATTACHMENT_BYTES;
module.exports.patchMainActivityForStagedShare = patchMainActivityForStagedShare;
