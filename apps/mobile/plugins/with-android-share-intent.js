const { withMainActivity } = require("expo/config-plugins");

const LEGACY_SHARE_HELPER_COMMENT = "// @generated inkade-share-intent";
const SHARE_HELPER_COMMENT = "// @generated inkade-share-intent-v2";
const SHARE_STAGING_DIR_NAME = "inkade-share-staging";
const SHARE_STAGING_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_STAGED_TEXT_CHARS = 131072;
const MAX_STAGED_TITLE_CHARS = 512;
const MAX_STAGED_FILES = 64;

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

function addImport(src, importLine) {
  if (src.includes(importLine)) return src;
  return src.replace(
    /package\s+[^\n]+\n/,
    (match) => `${match}${importLine}\n`,
  );
}

/**
 * Pure Kotlin generator patching `MainActivity.kt` to persist incoming `ACTION_SEND` payloads
 * (`text/*` and safe single `content://` attachment URIs) into an isolated private staging
 * directory and launch `inkade://capture?shareHandle=<handle>` without putting body content
 * in the deep-link URL query.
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

  private fun pruneStagedShareDir(dir: File, nowMs: Long) {
    val files = dir.listFiles() ?: return
    val ttlMs = ${SHARE_STAGING_TTL_MS}L
    for (file in files) {
      if (file.isFile && (nowMs - file.lastModified() > ttlMs || file.name.endsWith(".tmp"))) {
        runCatching { file.delete() }
      }
    }
    val remaining = dir.listFiles()?.filter { it.isFile && it.name.endsWith(".json") }
      ?.sortedBy { it.lastModified() }
      ?: return
    val overflow = remaining.size - ${MAX_STAGED_FILES - 1}
    if (overflow > 0) {
      for (i in 0 until overflow) {
        runCatching { remaining[i].delete() }
      }
    }
  }

  private fun extractSafeStreamAttachment(incoming: Intent, mimeType: String): JSONObject? {
    val streamUri: Uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      incoming.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
    } else {
      @Suppress("DEPRECATION")
      incoming.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
    } ?: return null
    if (streamUri.scheme?.lowercase() != "content") return null
    val authority = streamUri.authority?.lowercase()
    val ownPkg = packageName.lowercase()
    if (authority.isNullOrEmpty() || authority == ownPkg || authority.startsWith("$ownPkg.")) return null
    val resolvedType = contentResolver.getType(streamUri) ?: mimeType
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
    return JSONObject().apply {
      put("uri", streamUri.toString())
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
    val rawText = incoming.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
    val sharedText = truncateUtf16Safe(rawText, ${MAX_STAGED_TEXT_CHARS})
    val sharedSubject = truncateUtf16Safe(incoming.getStringExtra(Intent.EXTRA_SUBJECT)?.trim().orEmpty(), ${MAX_STAGED_TITLE_CHARS})
    val extractedUrl = Regex("https?://[^\\\\s<>\\"'\\u0060]+", RegexOption.IGNORE_CASE).find(sharedText)?.value
      ?.trimEnd(')', ',', '.', ';', '!', '?')
      .orEmpty()
    val attachmentObj = extractSafeStreamAttachment(incoming, mimeType)
    if (sharedText.isEmpty() && sharedSubject.isEmpty() && extractedUrl.isEmpty() && attachmentObj == null) {
      return null
    }

    val nowMs = System.currentTimeMillis()
    val stagingDir = File(cacheDir, "${SHARE_STAGING_DIR_NAME}").apply { mkdirs() }
    pruneStagedShareDir(stagingDir, nowMs)
    val handle = generateShareHandle()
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
    if (!written) return null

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

  contents = contents.replace(
    "    super.onCreate(null)",
    "    normalizeShareIntent(intent)?.let { setIntent(it) }\n    super.onCreate(null)",
  );

  contents = contents.replace(
    "  override fun getMainComponentName()",
    `${normalizeFn}\n  override fun getMainComponentName()`,
  );

  return contents;
}

/**
 * Normalizes Android `ACTION_SEND` (`text/*`, safe single image/PDF/file `content://` URI) into
 * an isolated private staging file referenced by an opaque `inkade://capture?shareHandle=<handle>` link.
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
module.exports.patchMainActivityForStagedShare = patchMainActivityForStagedShare;
