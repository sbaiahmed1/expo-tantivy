// swift-tools-version: 6.2
import PackageDescription

// For apps that link Expo modules with Swift Package Manager (Expo SDK 58's SwiftPM plugin, in
// preview). CocoaPods apps use ios/ExpoTantivy.podspec instead; both point at the same files.
//
// Expo's plugin builds this manifest through a symlink to the package root at
// `<app>/ios/build/generated/autolinking/expo/direct/expo-tantivy`, so `../ExpoModulesCoreHeaders`
// resolves next to that link, not next to this file.
let package = Package(
  name: "expo-tantivy",
  platforms: [
    .iOS("16.4")
  ],
  products: [
    .library(name: "ExpoTantivy", targets: ["ExpoTantivy"])
  ],
  dependencies: [
    .package(path: "../ExpoModulesCoreHeaders")
  ],
  targets: [
    // The Rust core, prebuilt by scripts/build-ios.sh: a static library with the UniFFI C header
    // and the `expo_tantivyFFI` module map.
    .binaryTarget(name: "ExpoTantivyFFI", path: "ios/ExpoTantivyFFI.xcframework"),
    .target(
      name: "ExpoTantivy",
      dependencies: [
        "ExpoTantivyFFI",
        .product(name: "ExpoModulesCoreHeaders", package: "ExpoModulesCoreHeaders"),
      ],
      path: "ios",
      exclude: ["ExpoTantivy.podspec", "ExpoTantivyFFI.xcframework"]
    ),
  ],
  swiftLanguageModes: [.v5]
)
