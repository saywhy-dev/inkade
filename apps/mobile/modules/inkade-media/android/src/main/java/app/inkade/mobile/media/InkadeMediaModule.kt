package app.inkade.mobile.media

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Base64
import androidx.core.content.ContextCompat
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID

private const val REQ_PICK_PHOTO = 4101
private const val REQ_PICK_FILE = 4102
private const val MAX_MEDIA_BYTES = 25 * 1024 * 1024

class InkadeMediaModule : Module() {
  private var pendingPhotoPromise: Promise? = null
  private var pendingFilePromise: Promise? = null
  private var mediaRecorder: MediaRecorder? = null
  private var recordingFile: File? = null

  private fun readUriPayload(uri: Uri, defaultFilename: String, defaultMimeType: String): Map<String, Any>? {
    return runCatching {
      val context = appContext.reactContext ?: return@runCatching null
      val resolver = context.contentResolver
      val bytes = resolver.openInputStream(uri)?.use { stream ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        var total = 0
        while (true) {
          val read = stream.read(buffer)
          if (read <= 0) break
          total += read
          if (total > MAX_MEDIA_BYTES) return@use null
          out.write(buffer, 0, read)
        }
        out.toByteArray()
      } ?: return@runCatching null
      if (bytes.isEmpty()) return@runCatching null

      var displayName: String? = null
      runCatching {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
          if (cursor.moveToFirst()) {
            val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (idx >= 0) displayName = cursor.getString(idx)
          }
        }
      }
      val filename = displayName?.takeIf { it.isNotBlank() } ?: defaultFilename
      val mimeType = runCatching { resolver.getType(uri) }.getOrNull() ?: defaultMimeType
      mapOf(
        "filename" to filename,
        "mimeType" to mimeType,
        "dataBase64" to Base64.encodeToString(bytes, Base64.NO_WRAP)
      )
    }.getOrNull()
  }

  private fun cleanupRecorder() {
    runCatching { mediaRecorder?.release() }
    mediaRecorder = null
    recordingFile?.delete()
    recordingFile = null
  }

  override fun definition() = ModuleDefinition {
    Name("InkadeMediaModule")

    Constant("isPhotoPickerSupported") { true }
    Constant("isFilePickerSupported") { true }
    Constant("isVoiceRecorderSupported") { true }

    OnActivityResult { _, payload ->
      if (payload.requestCode == REQ_PICK_PHOTO) {
        val promise = pendingPhotoPromise ?: return@OnActivityResult
        pendingPhotoPromise = null
        val uri = if (payload.resultCode == Activity.RESULT_OK) payload.data?.data else null
        val resolved = runCatching {
          uri?.let { readUriPayload(it, "capture-photo.jpg", "image/jpeg") }
        }.getOrNull()
        promise.resolve(resolved)
      } else if (payload.requestCode == REQ_PICK_FILE) {
        val promise = pendingFilePromise ?: return@OnActivityResult
        pendingFilePromise = null
        val uri = if (payload.resultCode == Activity.RESULT_OK) payload.data?.data else null
        val resolved = runCatching {
          uri?.let { readUriPayload(it, "import-file", "application/octet-stream") }
        }.getOrNull()
        promise.resolve(resolved)
      }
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

    AsyncFunction("stopVoiceRecordingAsync") {
      val recorder = mediaRecorder ?: return@AsyncFunction null
      val file = recordingFile
      val stopped = runCatching { recorder.stop() }.isSuccess
      runCatching { recorder.release() }
      mediaRecorder = null
      recordingFile = null
      if (!stopped || file == null || !file.isFile) {
        file?.delete()
        return@AsyncFunction null
      }
      val bytes = runCatching { file.readBytes() }.getOrNull()
      val filename = file.name
      file.delete()
      if (bytes == null || bytes.isEmpty()) return@AsyncFunction null
      mapOf(
        "filename" to filename,
        "mimeType" to "audio/mp4",
        "dataBase64" to Base64.encodeToString(bytes, Base64.NO_WRAP)
      )
    }

    AsyncFunction("cancelVoiceRecordingAsync") {
      runCatching { mediaRecorder?.stop() }
      cleanupRecorder()
    }
  }

  private fun startAndroidRecorder(context: android.content.Context): Boolean {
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
