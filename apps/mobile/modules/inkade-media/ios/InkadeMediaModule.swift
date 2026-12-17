import AVFoundation
import ExpoModulesCore
import Foundation
import PhotosUI
import UIKit
import UniformTypeIdentifiers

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
    let mimeType = utType?.preferredMIMEType ?? "image/jpeg"
    let baseName = provider.suggestedName?.trimmingCharacters(in: .whitespacesAndNewlines)
    let filename = (baseName?.isEmpty == false ? baseName! : "capture-photo") + "." + preferredExt

    provider.loadDataRepresentation(forTypeIdentifier: typeIdentifier) { [weak self] data, _ in
      defer { self?.retainedSelf = nil }
      guard let data = data, !data.isEmpty else {
        completion(nil)
        return
      }
      completion([
        "filename": filename,
        "mimeType": mimeType,
        "dataBase64": data.base64EncodedString()
      ])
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
    guard let data = try? Data(contentsOf: url) else {
      completion(nil)
      return
    }
    let filename = url.lastPathComponent.isEmpty ? "import-file" : url.lastPathComponent
    let ext = url.pathExtension
    let mimeType = UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
    completion([
      "filename": filename,
      "mimeType": mimeType,
      "dataBase64": data.base64EncodedString()
    ])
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

  private func cleanupRecordingFile() {
    if let url = recordingUrl {
      try? FileManager.default.removeItem(at: url)
    }
    recordingUrl = nil
    audioRecorder = nil
  }

  public func definition() -> ModuleDefinition {
    Name("InkadeMediaModule")

    Constant("isPhotoPickerSupported") { true }
    Constant("isFilePickerSupported") { true }
    Constant("isVoiceRecorderSupported") { true }

    AsyncFunction("pickPhotoAsync") { (promise: Promise) in
      DispatchQueue.main.async {
        guard let presenter = self.appContext?.utilities?.currentViewController() else {
          promise.resolve(nil)
          return
        }
        let delegate = InkadeMediaPickerDelegate()
        delegate.presentPhotoPicker(from: presenter) { payload in
          promise.resolve(payload)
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
          promise.resolve(payload)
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

    AsyncFunction("stopVoiceRecordingAsync") { () -> [String: Any]? in
      guard let recorder = self.audioRecorder, let url = self.recordingUrl else {
        return nil
      }
      recorder.stop()
      try? AVAudioSession.sharedInstance().setActive(false)
      let data = try? Data(contentsOf: url)
      let filename = url.lastPathComponent
      self.cleanupRecordingFile()
      guard let data = data, !data.isEmpty else {
        return nil
      }
      return [
        "filename": filename,
        "mimeType": "audio/mp4",
        "dataBase64": data.base64EncodedString()
      ]
    }

    AsyncFunction("cancelVoiceRecordingAsync") { () -> Void in
      self.audioRecorder?.stop()
      try? AVAudioSession.sharedInstance().setActive(false)
      self.cleanupRecordingFile()
    }
  }
}
