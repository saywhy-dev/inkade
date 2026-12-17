Pod::Spec.new do |s|
  s.name           = 'InkadeMedia'
  s.version        = '0.1.0'
  s.summary        = 'Inkade Native Capture Media Module (Photo Picker, Document Picker, Audio Recorder)'
  s.description    = 'Provides zero-dependency iOS PHPicker, UIDocumentPicker, and AVAudioRecorder bridges for Inkade Capture.'
  s.license        = 'MIT'
  s.author         = 'Inkade'
  s.homepage       = 'https://github.com/saywhy-dev/inkade'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'Foundation', 'UIKit', 'PhotosUI', 'UniformTypeIdentifiers', 'AVFoundation', 'ImageIO'

  s.source_files   = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
