Pod::Spec.new do |s|
  s.name           = 'InkadeOfflineShell'
  s.version        = '0.1.0'
  s.summary        = 'Inkade Offline WebView Static Shell (WKURLSchemeHandler) and Native HTTP Bridge'
  s.description    = 'Serves bundled apps/web/dist inside inkade-app://localhost with GET/HEAD enforcement and bridges API calls over URLSession.'
  s.license        = 'MIT'
  s.author         = 'Inkade'
  s.homepage       = 'https://github.com/saywhy-dev/inkade'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'WebKit', 'Foundation', 'Security'

  s.source_files   = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
