Pod::Spec.new do |s|
  s.name           = 'InkadeGlass'
  s.version        = '0.1.0'
  s.summary        = 'Inkade Native Glass Optical Views (Android AGSL RenderEffect + iOS Scroll Edge Blur)'
  s.description    = 'Provides the Android GPU RenderEffect glass view and the iOS public-API scroll edge progressive blur view.'
  s.license        = 'MIT'
  s.author         = 'Inkade'
  s.homepage       = 'https://github.com/saywhy-dev/inkade'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'UIKit', 'QuartzCore'

  s.source_files   = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
