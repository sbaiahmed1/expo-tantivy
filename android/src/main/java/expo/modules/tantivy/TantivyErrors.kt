package expo.modules.tantivy

import expo.modules.kotlin.exception.CodedException
import uniffi.expo_tantivy.InternalException
import uniffi.expo_tantivy.SearchException

class TantivyException(code: String, message: String) : CodedException(code, message, null)

/** Turns Rust errors into Expo exceptions with stable codes, the same as on iOS (see src/errors.ts). */
object TantivyErrors {
  inline fun <T> map(body: () -> T): T =
    try {
      body()
    } catch (e: Throwable) {
      throw from(e)
    }

  fun from(e: Throwable): Throwable =
    when (e) {
      is CodedException -> e
      is SearchException.InvalidSchema -> make("ERR_TANTIVY_INVALID_SCHEMA", e.detail)
      is SearchException.SchemaMismatch -> make("ERR_TANTIVY_SCHEMA_MISMATCH", e.detail)
      is SearchException.InvalidDocument -> make("ERR_TANTIVY_INVALID_DOCUMENT", e.detail)
      is SearchException.InvalidQuery -> make("ERR_TANTIVY_INVALID_QUERY", e.detail)
      is SearchException.Locked -> make("ERR_TANTIVY_LOCKED", e.detail)
      is SearchException.Closed -> make("ERR_TANTIVY_CLOSED", "the index is closed for writing")
      is SearchException.Io -> make("ERR_TANTIVY_IO", e.detail)
      is SearchException.Internal -> make("ERR_TANTIVY_INTERNAL", e.detail)
      // A Rust panic, or a UniFFI error such as a checksum mismatch.
      is InternalException -> make("ERR_TANTIVY_INTERNAL", e.message)
      else -> make("ERR_TANTIVY_INTERNAL", e.toString())
    }

  fun invalidPath(path: String) = make("ERR_TANTIVY_INVALID_PATH", "\"$path\" is not a valid index path")

  fun invalidArgument(message: String) = make("ERR_TANTIVY_INVALID_QUERY", message)

  private fun make(code: String, message: String?) = TantivyException(code, message ?: code)
}
