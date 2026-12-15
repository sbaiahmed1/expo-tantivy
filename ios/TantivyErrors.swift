import ExpoModulesCore

/// Turns Rust errors into Expo exceptions with stable codes. The codes are the same on Android;
/// src/errors.ts lists them for JS.
enum TantivyErrors {
  static func map<T>(_ body: () throws -> T) throws -> T {
    do {
      return try body()
    } catch {
      throw from(error)
    }
  }

  static func from(_ error: Error) -> Error {
    if error is Exception {
      return error
    }
    if let e = error as? SearchError {
      switch e {
      case .InvalidSchema(let message): return make("ERR_TANTIVY_INVALID_SCHEMA", message)
      case .SchemaMismatch(let message): return make("ERR_TANTIVY_SCHEMA_MISMATCH", message)
      case .InvalidDocument(let message): return make("ERR_TANTIVY_INVALID_DOCUMENT", message)
      case .InvalidQuery(let message): return make("ERR_TANTIVY_INVALID_QUERY", message)
      case .Locked(let message): return locked(message)
      case .Closed: return make("ERR_TANTIVY_CLOSED", "the index is closed for writing")
      case .Io(let message): return make("ERR_TANTIVY_IO", message)
      case .Internal(let message): return make("ERR_TANTIVY_INTERNAL", message)
      }
    }
    // A Rust panic, or a UniFFI error such as a checksum mismatch.
    return make("ERR_TANTIVY_INTERNAL", String(describing: error))
  }

  static func locked(_ message: String) -> Exception {
    make("ERR_TANTIVY_LOCKED", message)
  }

  static func invalidPath(_ path: String) -> Exception {
    make("ERR_TANTIVY_INVALID_PATH", "\"\(path)\" is not a valid index path")
  }

  static func invalidArgument(_ message: String) -> Exception {
    make("ERR_TANTIVY_INVALID_QUERY", message)
  }

  private static func make(_ code: String, _ message: String) -> Exception {
    Exception(name: "TantivyError", description: message, code: code)
  }
}
