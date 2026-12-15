import ExpoModulesCore

enum IndexPaths {
  /// A relative path lives under Application Support/expo-tantivy, which is excluded from
  /// iCloud and iTunes backups because an index can be rebuilt from the app's data.
  /// An absolute path or a file:// URL is used as given.
  static func resolve(_ path: String) throws -> String {
    if path.hasPrefix("file://") {
      guard let url = URL(string: path), url.isFileURL else {
        throw TantivyErrors.invalidPath(path)
      }
      return url.path
    }
    if path.hasPrefix("/") {
      return path
    }
    let parts = path.split(separator: "/", omittingEmptySubsequences: true)
    if parts.isEmpty || parts.contains("..") {
      throw TantivyErrors.invalidPath(path)
    }
    var base = try FileManager.default.url(
      for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
    ).appendingPathComponent("expo-tantivy", isDirectory: true)
    if !FileManager.default.fileExists(atPath: base.path) {
      try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try base.setResourceValues(values)
    }
    for part in parts {
      base.appendPathComponent(String(part), isDirectory: true)
    }
    return base.path
  }
}
