import AVFoundation
import ExpoModulesCore
import Foundation
import ImageIO
import PhotosUI
import UIKit
import UniformTypeIdentifiers

private let maxMediaBytes: Int64 = 10 * 1024 * 1024
private let maxImagePixelSize: CGFloat = 2048
private let errMediaTooLarge = "ERR_MEDIA_TOO_LARGE"

private func downsampleImageToTempJpeg(sourceUrl: URL, baseFilename: String) -> [String: Any]? {
  let cleanBase = (baseFilename as NSString).deletingPathExtension
  let finalFilename = (cleanBase.isEmpty ? "capture-photo" : cleanBase) + ".jpg"
  let destUrl = FileManager.default.temporaryDirectory
    .appendingPathComponent("inkade-photo-\(UUID().uuidString).jpg")

  let sourceOptions: [CFString: Any] = [kCGImageSourceShouldCache: false]
  if let imageSource = CGImageSourceCreateWithURL(sourceUrl as CFURL, sourceOptions as CFDictionary) {
    let thumbOptions: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxImagePixelSize
    ]
    if let cgImage = CGImageSourceCreateThumbnailAtIndex(imageSource, 0, thumbOptions as CFDictionary) {
      let uiImage = UIImage(cgImage: cgImage)
      for quality in [CGFloat(0.82), CGFloat(0.65)] {
        if let jpegData = uiImage.jpegData(compressionQuality: quality),
           !jpegData.isEmpty,
           Int64(jpegData.count) <= maxMediaBytes {
          do {
            try jpegData.write(to: destUrl, options: .atomic)
            return [
              "filename": finalFilename,
              "mimeType": "image/jpeg",
              "uri": destUrl.absoluteString,
              "byteSize": Int64(jpegData.count)
            ]
          } catch {
            try? FileManager.default.removeItem(at: destUrl)
            return nil
          }
        }
      }
      return ["errorCode": errMediaTooLarge]
    }
  }

  let fileSize = (try? sourceUrl.resourceValues(forKeys: [.fileSizeKey]).fileSize).map { Int64($0) } ?? 0
  if fileSize <= 0 {
    return nil
  }
  if fileSize > maxMediaBytes {
    return ["errorCode": errMediaTooLarge]
  }
  let ext = sourceUrl.pathExtension.isEmpty ? "jpg" : sourceUrl.pathExtension
  let fallbackUrl = FileManager.default.temporaryDirectory
    .appendingPathComponent("inkade-photo-\(UUID().uuidString).\(ext)")
  do {
    try FileManager.default.copyItem(at: sourceUrl, to: fallbackUrl)
    let mimeType = UTType(filenameExtension: ext)?.preferredMIMEType ?? "image/jpeg"
    return [
      "filename": baseFilename.isEmpty ? "capture-photo.\(ext)" : baseFilename,
      "mimeType": mimeType,
      "uri": fallbackUrl.absoluteString,
      "byteSize": fileSize
    ]
  } catch {
    try? FileManager.default.removeItem(at: fallbackUrl)
    return nil
  }
}

private final class InkadeMediaPickerDelegate: NSObject, PHPickerViewControllerDelegate, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
  private var photoCompletion: (([String: Any]?) -> Void)?
  private var fileCompletion: (([String: Any]?) -> Void)?
  private var retainedSelf: InkadeMediaPickerDelegate?

  func presentPhotoPicker(from presenter: UIViewController, completion: @escaping ([String: Any]?) -> Void) {
    self.photoCompletion = completion
    self.retainedSelf = self
    var config = PHPickerConfiguration(photoLibrary: .shared())
    config.selectionLimit = 1
    config.filter = .images
    let picker = PHPickerViewController(configuration: config)
    picker.delegate = self
    picker.presentationController?.delegate = self
    presenter.present(picker, animated: true)
  }

  func presentFilePicker(from presenter: UIViewController, completion: @escaping ([String: Any]?) -> Void) {
    self.fileCompletion = completion
    self.retainedSelf = self
    let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
    picker.allowsMultipleSelection = false
    picker.delegate = self
    picker.presentationController?.delegate = self
    presenter.present(picker, animated: true)
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    let pendingPhoto = photoCompletion
    let pendingFile = fileCompletion
    photoCompletion = nil
    fileCompletion = nil
    retainedSelf = nil
    pendingPhoto?(nil)
    pendingFile?(nil)
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    guard let completion = photoCompletion else {
      retainedSelf = nil
      return
    }
    photoCompletion = nil

    guard let provider = results.first?.itemProvider else {
      retainedSelf = nil
      completion(nil)
      return
    }

    let typeIdentifier = provider.registeredTypeIdentifiers.first ?? UTType.image.identifier
    let utType = UTType(typeIdentifier)
    let preferredExt = utType?.preferredFilenameExtension ?? "jpg"
    let baseName = provider.suggestedName?.trimmingCharacters(in: .whitespacesAndNewlines)
    let filename = (baseName?.isEmpty == false ? baseName! : "capture-photo") + "." + preferredExt

    provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { [weak self] url, _ in
      defer { self?.retainedSelf = nil }
      guard let url = url else {
        completion(nil)
        return
      }
      let payload = downsampleImageToTempJpeg(sourceUrl: url, baseFilename: filename)
      completion(payload)
    }
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard let completion = fileCompletion else {
      retainedSelf = nil
      return
    }
    fileCompletion = nil
    defer { retainedSelf = nil }

    guard let url = urls.first else {
      completion(nil)
      return
    }
    let scoped = url.startAccessingSecurityScopedResource()
    defer {
      if scoped { url.stopAccessingSecurityScopedResource() }
    }

    let fileSize = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize).map { Int64($0) }
      ?? ((try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value ?? 0)
    if fileSize <= 0 {
      completion(nil)
      return
    }
    if fileSize > maxMediaBytes {
      completion(["errorCode": errMediaTooLarge])
      return
    }

    let filename = url.lastPathComponent.isEmpty ? "import-file" : url.lastPathComponent
    let ext = url.pathExtension
    let mimeType = UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
    let safeExt = ext.isEmpty ? "" : ".\(ext)"
    let destUrl = FileManager.default.temporaryDirectory
      .appendingPathComponent("inkade-file-\(UUID().uuidString)\(safeExt)")
    do {
      try FileManager.default.copyItem(at: url, to: destUrl)
      completion([
        "filename": filename,
        "mimeType": mimeType,
        "uri": destUrl.absoluteString,
        "byteSize": fileSize
      ])
    } catch {
      try? FileManager.default.removeItem(at: destUrl)
      completion(nil)
    }
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    let completion = fileCompletion
    fileCompletion = nil
    retainedSelf = nil
    completion?(nil)
  }
}

public final class InkadeMediaModule: Module {
  private var audioRecorder: AVAudioRecorder?
  private var recordingUrl: URL?

  deinit {
    audioRecorder?.stop()
    cleanupRecordingFile()
  }

  private func voiceSupportDirectory() throws -> URL {
    let base = try FileManager.default.url(
      for: .applicationSupportDirectory,
      in: .userDomainMask,
      appropriateFor: nil,
      create: true
    )
    let dir = base.appendingPathComponent("inkade-voice", isDirectory: true)
    if !FileManager.default.fileExists(atPath: dir.path) {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    return dir
  }

  private func isManagedMediaUrl(_ url: URL) -> Bool {
    guard url.isFileURL else { return false }
    let standardized = url.standardizedFileURL.path
    let tempPath = FileManager.default.temporaryDirectory.standardizedFileURL.path
    if standardized.hasPrefix(tempPath) {
      return true
    }
    if let voiceDir = try? voiceSupportDirectory().standardizedFileURL.path,
       standardized.hasPrefix(voiceDir) {
      return true
    }
    return false
  }

  private func cleanupRecordingFile() {
    if let url = recordingUrl {
      try? FileManager.default.removeItem(at: url)
    }
    recordingUrl = nil
    audioRecorder = nil
  }

  private func resolvePickerPayload(_ payload: [String: Any]?, promise: Promise) {
    if let errorCode = payload?["errorCode"] as? String, errorCode == errMediaTooLarge {
      promise.reject(errMediaTooLarge, "Media exceeds 10 MiB limit", nil)
      return
    }
    promise.resolve(payload)
  }

  private func writeMultipartBodyFile(
    sourceUrl: URL,
    fieldName: String,
    filename: String,
    mimeType: String,
    fields: [String: String],
    boundary: String
  ) throws -> URL {
    let bodyUrl = FileManager.default.temporaryDirectory
      .appendingPathComponent("inkade-upload-\(UUID().uuidString).multipart")
    FileManager.default.createFile(atPath: bodyUrl.path, contents: nil)
    guard let outHandle = FileHandle(forWritingAtPath: bodyUrl.path),
          let inStream = InputStream(url: sourceUrl) else {
      try? FileManager.default.removeItem(at: bodyUrl)
      throw NSError(domain: "InkadeMedia", code: 1, userInfo: [NSLocalizedDescriptionKey: "Cannot open upload stream"])
    }
    defer {
      try? outHandle.close()
      inStream.close()
    }

    func appendString(_ value: String) {
      if let data = value.data(using: .utf8) {
        outHandle.write(data)
      }
    }

    for (key, value) in fields {
      let safeKey = key.replacingOccurrences(of: "\"", with: "_")
      appendString("--\(boundary)\r\n")
      appendString("Content-Disposition: form-data; name=\"\(safeKey)\"\r\n\r\n")
      appendString("\(value)\r\n")
    }

    let safeField = fieldName.replacingOccurrences(of: "\"", with: "_")
    let safeName = filename.replacingOccurrences(of: "\"", with: "_")
    appendString("--\(boundary)\r\n")
    appendString("Content-Disposition: form-data; name=\"\(safeField)\"; filename=\"\(safeName)\"\r\n")
    appendString("Content-Type: \(mimeType)\r\n\r\n")

    inStream.open()
    let bufferSize = 64 * 1024
    let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: bufferSize)
    defer { buffer.deallocate() }
    while inStream.hasBytesAvailable {
      let bytesRead = inStream.read(buffer, maxLength: bufferSize)
      if bytesRead < 0 {
        throw inStream.streamError ?? NSError(domain: "InkadeMedia", code: 2)
      }
      if bytesRead == 0 {
        break
      }
      outHandle.write(Data(bytesNoCopy: buffer, count: bytesRead, deallocator: .none))
    }

    appendString("\r\n--\(boundary)--\r\n")
    return bodyUrl
  }

  public func definition() -> ModuleDefinition {
    Name("InkadeMediaModule")

    Constant("isPhotoPickerSupported") { true }
    Constant("isFilePickerSupported") { true }
    Constant("isVoiceRecorderSupported") { true }
    Constant("maxMediaBytes") { maxMediaBytes }

    AsyncFunction("pickPhotoAsync") { (promise: Promise) in
      DispatchQueue.main.async {
        guard let presenter = self.appContext?.utilities?.currentViewController() else {
          promise.resolve(nil)
          return
        }
        let delegate = InkadeMediaPickerDelegate()
        delegate.presentPhotoPicker(from: presenter) { payload in
          self.resolvePickerPayload(payload, promise: promise)
        }
      }
    }

    AsyncFunction("pickFileAsync") { (promise: Promise) in
      DispatchQueue.main.async {
        guard let presenter = self.appContext?.utilities?.currentViewController() else {
          promise.resolve(nil)
          return
        }
        let delegate = InkadeMediaPickerDelegate()
        delegate.presentFilePicker(from: presenter) { payload in
          self.resolvePickerPayload(payload, promise: promise)
        }
      }
    }

    AsyncFunction("startVoiceRecordingAsync") { (promise: Promise) in
      let session = AVAudioSession.sharedInstance()
      session.requestRecordPermission { granted in
        guard granted else {
          promise.resolve(false)
          return
        }
        DispatchQueue.main.async {
          do {
            self.cleanupRecordingFile()
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try session.setActive(true)
            let url = FileManager.default.temporaryDirectory
              .appendingPathComponent("inkade-voice-\(UUID().uuidString).m4a")
            let settings: [String: Any] = [
              AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
              AVSampleRateKey: 44100.0,
              AVNumberOfChannelsKey: 1,
              AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue
            ]
            let recorder = try AVAudioRecorder(url: url, settings: settings)
            let started = recorder.record()
            if !started {
              try? FileManager.default.removeItem(at: url)
              promise.resolve(false)
              return
            }
            self.audioRecorder = recorder
            self.recordingUrl = url
            promise.resolve(true)
          } catch {
            self.cleanupRecordingFile()
            promise.resolve(false)
          }
        }
      }
    }

    AsyncFunction("stopVoiceRecordingAsync") { (promise: Promise) in
      guard let recorder = self.audioRecorder, let url = self.recordingUrl else {
        promise.resolve(nil)
        return
      }
      recorder.stop()
      self.audioRecorder = nil
      self.recordingUrl = nil
      try? AVAudioSession.sharedInstance().setActive(false)

      let attrs = try? FileManager.default.attributesOfItem(atPath: url.path)
      let byteSize = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
      if byteSize <= 0 {
        try? FileManager.default.removeItem(at: url)
        promise.resolve(nil)
        return
      }
      if byteSize > maxMediaBytes {
        try? FileManager.default.removeItem(at: url)
        promise.reject(errMediaTooLarge, "Recording exceeds 10 MiB limit", nil)
        return
      }
      promise.resolve([
        "filename": url.lastPathComponent,
        "mimeType": "audio/mp4",
        "uri": url.absoluteString,
        "byteSize": byteSize
      ])
    }

    AsyncFunction("cancelVoiceRecordingAsync") { () -> Void in
      self.audioRecorder?.stop()
      try? AVAudioSession.sharedInstance().setActive(false)
      self.cleanupRecordingFile()
    }

    AsyncFunction("persistVoiceRecordingAsync") { (uriString: String) -> String? in
      guard let srcUrl = URL(string: uriString),
            self.isManagedMediaUrl(srcUrl),
            FileManager.default.fileExists(atPath: srcUrl.path) else {
        return nil
      }
      let dir = try self.voiceSupportDirectory()
      let destUrl = dir.appendingPathComponent(srcUrl.lastPathComponent)
      if srcUrl.standardizedFileURL == destUrl.standardizedFileURL {
        return destUrl.absoluteString
      }
      try? FileManager.default.removeItem(at: destUrl)
      try FileManager.default.moveItem(at: srcUrl, to: destUrl)
      return destUrl.absoluteString
    }

    AsyncFunction("cleanupTempFileAsync") { (uriString: String) -> Void in
      guard let url = URL(string: uriString), self.isManagedMediaUrl(url) else {
        return
      }
      try? FileManager.default.removeItem(at: url)
    }

    AsyncFunction("uploadMultipartAsync") { (input: [String: Any], promise: Promise) in
      guard let urlStr = input["url"] as? String,
            let targetUrl = URL(string: urlStr),
            targetUrl.scheme == "http" || targetUrl.scheme == "https",
            let fileUriStr = input["fileUri"] as? String,
            let fileUrl = URL(string: fileUriStr),
            self.isManagedMediaUrl(fileUrl),
            FileManager.default.fileExists(atPath: fileUrl.path) else {
        promise.reject("ERR_INVALID_UPLOAD", "Invalid multipart upload parameters", nil)
        return
      }

      let attrs = try? FileManager.default.attributesOfItem(atPath: fileUrl.path)
      let byteSize = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
      if byteSize <= 0 || byteSize > maxMediaBytes {
        promise.reject(errMediaTooLarge, "Media exceeds 10 MiB limit", nil)
        return
      }

      let fieldName = (input["fieldName"] as? String)?.isEmpty == false ? (input["fieldName"] as! String) : "file"
      let filename = (input["filename"] as? String)?.isEmpty == false ? (input["filename"] as! String) : fileUrl.lastPathComponent
      let mimeType = (input["mimeType"] as? String)?.isEmpty == false ? (input["mimeType"] as! String) : "application/octet-stream"
      let headers = input["headers"] as? [String: String] ?? [:]
      let fields = input["fields"] as? [String: String] ?? [:]
      let timeoutSec = max(5.0, (input["timeoutMs"] as? Double ?? 60_000.0) / 1000.0)

      DispatchQueue.global(qos: .userInitiated).async {
        let boundary = "InkadeBoundary-\(UUID().uuidString)"
        let multipartFileUrl: URL
        do {
          multipartFileUrl = try self.writeMultipartBodyFile(
            sourceUrl: fileUrl,
            fieldName: fieldName,
            filename: filename,
            mimeType: mimeType,
            fields: fields,
            boundary: boundary
          )
        } catch {
          promise.reject("ERR_UPLOAD_PREPARE", error.localizedDescription, error)
          return
        }

        var request = URLRequest(url: targetUrl, timeoutInterval: timeoutSec)
        request.httpMethod = "POST"
        for (key, value) in headers {
          if key.lowercased() != "content-type" {
            request.setValue(value, forHTTPHeaderField: key)
          }
        }
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")

        let task = URLSession.shared.uploadTask(with: request, fromFile: multipartFileUrl) { data, response, error in
          try? FileManager.default.removeItem(at: multipartFileUrl)
          if let error = error {
            promise.reject("ERR_UPLOAD_NETWORK", error.localizedDescription, error)
            return
          }
          guard let httpResponse = response as? HTTPURLResponse else {
            promise.reject("ERR_UPLOAD_NETWORK", "Missing HTTP response", nil)
            return
          }
          let bodyStr = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
          promise.resolve([
            "status": httpResponse.statusCode,
            "body": bodyStr
          ])
        }
        task.resume()
      }
    }
  }
}
