require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'ExpoTantivy'
  s.version        = package['version']
  s.summary        = package['description']
  s.description    = package['description']
  s.license        = package['license']
  s.author         = package['author']
  s.homepage       = package['homepage']
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/sbaiahmed1/expo-tantivy' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # The Rust core, prebuilt by scripts/build-ios.sh. It carries the UniFFI C header and the
  # `expo_tantivyFFI` module map that ios/generated/expo_tantivy.swift imports.
  s.vendored_frameworks = 'ExpoTantivyFFI.xcframework'

  # The simulator slice is Apple silicon only. A build for every simulator architecture, such as
  # a Release build or a generic simulator destination, would otherwise try to link an Intel
  # slice that doesn't exist. The app needs the setting too, because it links the library.
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'x86_64',
  }
  s.user_target_xcconfig = {
    'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'x86_64',
  }

  # Only our Swift: a ** glob would also pick up the headers inside the XCFramework.
  s.source_files = '*.swift', 'generated/*.swift'
end
