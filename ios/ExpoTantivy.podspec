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

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  # Only our Swift: a ** glob would also pick up the headers inside the XCFramework.
  s.source_files = '*.swift', 'generated/*.swift'
end
