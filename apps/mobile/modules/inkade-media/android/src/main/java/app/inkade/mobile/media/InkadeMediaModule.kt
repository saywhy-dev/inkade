package app.inkade.mobile.media

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.core.content.ContextCompat
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.roundToInt

private const val REQ_PICK_PHOTO = 4101
private const val REQ_PICK_FILE = 4102
private const val MAX_MEDIA_BYTES = 10L * 1024L * 1024L
private const val MAX_IMAGE_DIMENSION = 2048
private const val IO_BUFFER_BYTES = 16 * 1024
private const val ERR_MEDIA_TOO_LARGE = "ERR_MEDIA_TOO_LARGE"

private class MediaTooLargeException : Exception("Media exceeds 10 MiB limit")

class InkadeMediaModule : Module() {
  private var pendingPhotoPromise: Promise? = null
  private var pendingFilePromise: Promise? = null
  private var mediaRecorder: MediaRecorder? = null
  private var recordingFile: File? = null
  private val ioExecutor: ExecutorService = Executors.newSingleThreadExecutor()

  private fun queryDisplayName(context: Context, uri: Uri, defaultFilename: String): String {
    var displayName: String? = null
    runCatching {
      context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
          val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (idx >= 0) displayName = cursor.getString(idx)
        }
      }
    }
    return displayName?.takeIf { it.isNotBlank() } ?: defaultFilename
  }

  private fun decodeDownsampledBitmap(context: Context, uri: Uri): Bitmap? {
    val resolver = context.contentResolver
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val source = ImageDecoder.createSource(resolver, uri)
      return ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
        val srcW = info.size.width
        val srcH = info.size.height
        val maxSide = max(srcW, srcH)
        if (maxSide > MAX_IMAGE_DIMENSION && maxSide > 0) {
          val scale = MAX_IMAGE_DIMENSION.toFloat() / maxSide.toFloat()
          decoder.setTargetSize(
            max(1, (srcW * scale).roundToInt()),
            max(1, (srcH * scale).roundToInt()),
          )
        }
      }
    }

    val boundsOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { stream ->
      BitmapFactory.decodeStream(stream, null, boundsOpts)
    }
    var sampleSize = 1
    var w = boundsOpts.outWidth
    var h = boundsOpts.outHeight
    while (max(w, h) > MAX_IMAGE_DIMENSION && w > 0 && h > 0) {
      sampleSize *= 2
      w /= 2
      h /= 2
    }
    val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
    return resolver.openInputStream(uri)?.use { stream ->
      BitmapFactory.decodeStream(stream, null, decodeOpts)
    }
  }

  private fun processPhotoUriToTempFile(context: Context, uri: Uri): Map<String, Any>? {
    val rawName = queryDisplayName(context, uri, "capture-photo.jpg")
    val baseName = rawName.substringBeforeLast('.', rawName).ifBlank { "capture-photo" }
    val jpegName = "$baseName.jpg"
    val bitmap = decodeDownsampledBitmap(context, uri)
    if (bitmap != null) {
      val outFile = File(context.cacheDir, "inkade-photo-${UUID.randomUUID()}.jpg")
      try {
        for (quality in intArrayOf(82, 65)) {
          FileOutputStream(outFile).use { fos ->
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality, fos)
          }
          val size = outFile.length()
          if (size in 1L..MAX_MEDIA_BYTES) {
            return mapOf(
              "filename" to jpegName,
              "mimeType" to "image/jpeg",
              "uri" to Uri.fromFile(outFile).toString(),
              "byteSize" to size,
            )
          }
        }
        outFile.delete()
        throw MediaTooLargeException()
      } catch (err: Throwable) {
        outFile.delete()
        throw err
      } finally {
        bitmap.recycle()
      }
    }
    return copyFileUriToTempFile(context, uri, "capture-photo.jpg", "image/jpeg")
  }

  private fun copyFileUriToTempFile(
    context: Context,
    uri: Uri,
    defaultFilename: String,
    defaultMimeType: String,
  ): Map<String, Any>? {
    val resolver = context.contentResolver
    val outFile = File(context.cacheDir, "inkade-file-${UUID.randomUUID()}")
    var total = 0L
    try {
      val opened = resolver.openInputStream(uri)?.use { input ->
        FileOutputStream(outFile).use { output ->
          val buffer = ByteArray(IO_BUFFER_BYTES)
          while (true) {
            val read = input.read(buffer)
            if (read <= 0) break
            total += read
            if (total > MAX_MEDIA_BYTES) {
              throw MediaTooLargeException()
            }
            output.write(buffer, 0, read)
          }
        }
        true
      } ?: false
      if (!opened || total <= 0L) {
        outFile.delete()
        return null
      }
      val filename = queryDisplayName(context, uri, defaultFilename)
      val mimeType = runCatching { resolver.getType(uri) }.getOrNull() ?: defaultMimeType
      return mapOf(
        "filename" to filename,
        "mimeType" to mimeType,
        "uri" to Uri.fromFile(outFile).toString(),
        "byteSize" to total,
      )
    } catch (err: Throwable) {
      outFile.delete()
      throw err
    }
  }

  private fun voiceSupportDir(context: Context): File {
    val dir = File(context.filesDir, "inkade-voice")
    if (!dir.exists()) dir.mkdirs()
    return dir
  }

  private fun resolveManagedFile(context: Context, uriString: String): File? {
    val uri = runCatching { Uri.parse(uriString) }.getOrNull() ?: return null
    if (uri.scheme != "file") return null
    val path = uri.path ?: return null
    val candidate = File(path)
    val canonical = runCatching { candidate.canonicalPath }.getOrNull() ?: return null
    val cacheRoot = runCatching { context.cacheDir.canonicalPath }.getOrNull()
    val voiceRoot = runCatching { voiceSupportDir(context).canonicalPath }.getOrNull()
    val allowed = (cacheRoot != null && canonical.startsWith(cacheRoot)) ||
      (voiceRoot != null && canonical.startsWith(voiceRoot))
    return if (allowed) candidate else null
  }

  private fun settlePendingPickerPromises() {
    pendingPhotoPromise?.let {
      pendingPhotoPromise = null
      runCatching { it.resolve(null) }
    }
    pendingFilePromise?.let {
      pendingFilePromise = null
      runCatching { it.resolve(null) }
    }
  }

  private fun cleanupRecorder() {
    runCatching { mediaRecorder?.stop() }
    runCatching { mediaRecorder?.release() }
    mediaRecorder = null
    recordingFile?.delete()
    recordingFile = null
  }

  private fun handlePickerResult(
    promise: Promise,
    uri: Uri?,
    isPhoto: Boolean,
  ) {
    if (uri == null) {
      promise.resolve(null)
      return
    }
    val context = appContext.reactContext
    if (context == null) {
      promise.resolve(null)
      return
    }
    ioExecutor.execute {
      try {
        val result = if (isPhoto) {
          processPhotoUriToTempFile(context, uri)
        } else {
          copyFileUriToTempFile(context, uri, "import-file", "application/octet-stream")
        }
        promise.resolve(result)
      } catch (_: MediaTooLargeException) {
        promise.reject(ERR_MEDIA_TOO_LARGE, "Media exceeds 10 MiB limit", null)
      } catch (_: Throwable) {
        promise.resolve(null)
      }
    }
  }

  private fun writeAscii(out: OutputStream, value: String) {
    out.write(value.toByteArray(Charsets.UTF_8))
  }

  override fun definition() = ModuleDefinition {
    Name("InkadeMediaModule")

    Constant("isPhotoPickerSupported") { true }
    Constant("isFilePickerSupported") { true }
    Constant("isVoiceRecorderSupported") { true }
    Constant("maxMediaBytes") { MAX_MEDIA_BYTES }

    OnActivityResult { _, payload ->
      if (payload.requestCode == REQ_PICK_PHOTO) {
        val promise = pendingPhotoPromise ?: return@OnActivityResult
        pendingPhotoPromise = null
        val uri = if (payload.resultCode == Activity.RESULT_OK) payload.data?.data else null
        handlePickerResult(promise, uri, isPhoto = true)
      } else if (payload.requestCode == REQ_PICK_FILE) {
        val promise = pendingFilePromise ?: return@OnActivityResult
        pendingFilePromise = null
        val uri = if (payload.resultCode == Activity.RESULT_OK) payload.data?.data else null
        handlePickerResult(promise, uri, isPhoto = false)
      }
    }

    OnActivityDestroys {
      settlePendingPickerPromises()
    }

    OnDestroy {
      settlePendingPickerPromises()
      cleanupRecorder()
      runCatching { ioExecutor.shutdownNow() }
    }

    AsyncFunction("pickPhotoAsync") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || pendingPhotoPromise != null) {
        promise.resolve(null)
        return@AsyncFunction
      }
      pendingPhotoPromise = promise
      val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "image/*"
      }
      try {
        activity.startActivityForResult(intent, REQ_PICK_PHOTO)
      } catch (_: Throwable) {
        pendingPhotoPromise = null
        promise.resolve(null)
      }
    }

    AsyncFunction("pickFileAsync") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || pendingFilePromise != null) {
        promise.resolve(null)
        return@AsyncFunction
      }
      pendingFilePromise = promise
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "*/*"
      }
      try {
        activity.startActivityForResult(intent, REQ_PICK_FILE)
      } catch (_: Throwable) {
        pendingFilePromise = null
        promise.resolve(null)
      }
    }

    AsyncFunction("startVoiceRecordingAsync") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.resolve(false)
        return@AsyncFunction
      }
      val hasPermission = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.RECORD_AUDIO
      ) == PackageManager.PERMISSION_GRANTED
      if (!hasPermission) {
        val perms = appContext.permissions
        if (perms == null) {
          promise.resolve(false)
          return@AsyncFunction
        }
        perms.askForPermissions(
          { results ->
            val granted = results[Manifest.permission.RECORD_AUDIO]?.status == PermissionsStatus.GRANTED
            if (!granted) {
              promise.resolve(false)
            } else {
              promise.resolve(startAndroidRecorder(context))
            }
          },
          Manifest.permission.RECORD_AUDIO
        )
        return@AsyncFunction
      }
      promise.resolve(startAndroidRecorder(context))
    }

    AsyncFunction("stopVoiceRecordingAsync") { promise: Promise ->
      val recorder = mediaRecorder
      val file = recordingFile
      if (recorder == null) {
        promise.resolve(null)
        return@AsyncFunction
      }
      val stopped = runCatching { recorder.stop() }.isSuccess
      runCatching { recorder.release() }
      mediaRecorder = null
      recordingFile = null
      if (!stopped || file == null || !file.isFile || file.length() <= 0L) {
        file?.delete()
        promise.resolve(null)
        return@AsyncFunction
      }
      val byteSize = file.length()
      if (byteSize > MAX_MEDIA_BYTES) {
        file.delete()
        promise.reject(ERR_MEDIA_TOO_LARGE, "Recording exceeds 10 MiB limit", null)
        return@AsyncFunction
      }
      promise.resolve(
        mapOf(
          "filename" to file.name,
          "mimeType" to "audio/mp4",
          "uri" to Uri.fromFile(file).toString(),
          "byteSize" to byteSize,
        ),
      )
    }

    AsyncFunction("cancelVoiceRecordingAsync") {
      cleanupRecorder()
    }

    AsyncFunction("persistVoiceRecordingAsync") { uriString: String ->
      val context = appContext.reactContext ?: return@AsyncFunction null
      val src = resolveManagedFile(context, uriString) ?: return@AsyncFunction null
      if (!src.isFile) return@AsyncFunction null
      val dir = voiceSupportDir(context)
      val dest = File(dir, src.name)
      if (src.canonicalPath == dest.canonicalPath) {
        return@AsyncFunction Uri.fromFile(dest).toString()
      }
      if (src.renameTo(dest)) {
        return@AsyncFunction Uri.fromFile(dest).toString()
      }
      src.inputStream().use { input ->
        FileOutputStream(dest).use { output -> input.copyTo(output, IO_BUFFER_BYTES) }
      }
      src.delete()
      Uri.fromFile(dest).toString()
    }

    AsyncFunction("cleanupTempFileAsync") { uriString: String ->
      val context = appContext.reactContext ?: return@AsyncFunction
      val target = resolveManagedFile(context, uriString) ?: return@AsyncFunction
      runCatching { target.delete() }
    }

    AsyncFunction("uploadMultipartAsync") { input: Map<String, Any?>, promise: Promise ->
      val context = appContext.reactContext
      val urlStr = input["url"] as? String
      val fileUriStr = input["fileUri"] as? String
      if (context == null || urlStr.isNullOrBlank() ||
        (!urlStr.startsWith("http://") && !urlStr.startsWith("https://")) ||
        fileUriStr.isNullOrBlank()
      ) {
        promise.reject("ERR_INVALID_UPLOAD", "Invalid multipart upload parameters", null)
        return@AsyncFunction
      }
      val file = resolveManagedFile(context, fileUriStr)
      if (file == null || !file.isFile) {
        promise.reject("ERR_INVALID_UPLOAD", "Upload file not found", null)
        return@AsyncFunction
      }
      val byteSize = file.length()
      if (byteSize <= 0L || byteSize > MAX_MEDIA_BYTES) {
        promise.reject(ERR_MEDIA_TOO_LARGE, "Media exceeds 10 MiB limit", null)
        return@AsyncFunction
      }

      val fieldName = (input["fieldName"] as? String)?.takeIf { it.isNotBlank() } ?: "file"
      val filename = (input["filename"] as? String)?.takeIf { it.isNotBlank() } ?: file.name
      val mimeType = (input["mimeType"] as? String)?.takeIf { it.isNotBlank() } ?: "application/octet-stream"
      val timeoutMs = ((input["timeoutMs"] as? Number)?.toInt() ?: 60_000).coerceAtLeast(5_000)
      val rawHeaders = input["headers"] as? Map<*, *>
      val rawFields = input["fields"] as? Map<*, *>

      ioExecutor.execute {
        var conn: HttpURLConnection? = null
        try {
          val boundary = "InkadeBoundary-${UUID.randomUUID()}"
          conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            useCaches = false
            connectTimeout = timeoutMs
            readTimeout = timeoutMs
            setChunkedStreamingMode(IO_BUFFER_BYTES)
            rawHeaders?.forEach { (k, v) ->
              if (k is String && v is String && !k.equals("content-type", ignoreCase = true)) {
                setRequestProperty(k, v)
              }
            }
            setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
          }

          conn.outputStream.use { out ->
            rawFields?.forEach { (k, v) ->
              if (k is String && v is String) {
                val safeKey = k.replace("\"", "_")
                writeAscii(out, "--$boundary\r\n")
                writeAscii(out, "Content-Disposition: form-data; name=\"$safeKey\"\r\n\r\n")
                writeAscii(out, "$v\r\n")
              }
            }
            val safeField = fieldName.replace("\"", "_")
            val safeName = filename.replace("\"", "_")
            writeAscii(out, "--$boundary\r\n")
            writeAscii(out, "Content-Disposition: form-data; name=\"$safeField\"; filename=\"$safeName\"\r\n")
            writeAscii(out, "Content-Type: $mimeType\r\n\r\n")
            FileInputStream(file).use { inputStream ->
              val buffer = ByteArray(IO_BUFFER_BYTES)
              while (true) {
                val read = inputStream.read(buffer)
                if (read <= 0) break
                out.write(buffer, 0, read)
              }
            }
            writeAscii(out, "\r\n--$boundary--\r\n")
            out.flush()
          }

          val status = conn.responseCode
          val bodyStream = if (status in 200..299) conn.inputStream else conn.errorStream
          val body = bodyStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
          promise.resolve(mapOf("status" to status, "body" to body))
        } catch (err: Throwable) {
          promise.reject("ERR_UPLOAD_NETWORK", err.message ?: "Multipart upload failed", err)
        } finally {
          conn?.disconnect()
        }
      }
    }
  }

  private fun startAndroidRecorder(context: Context): Boolean {
    cleanupRecorder()
    val outFile = File(context.cacheDir, "inkade-voice-${UUID.randomUUID()}.m4a")
    val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      MediaRecorder(context)
    } else {
      @Suppress("DEPRECATION")
      MediaRecorder()
    }
    return try {
      recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
      recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
      recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
      recorder.setAudioSamplingRate(44100)
      recorder.setAudioEncodingBitRate(96000)
      recorder.setOutputFile(outFile.absolutePath)
      recorder.prepare()
      recorder.start()
      mediaRecorder = recorder
      recordingFile = outFile
      true
    } catch (_: Throwable) {
      runCatching { recorder.release() }
      outFile.delete()
      false
    }
  }
}
