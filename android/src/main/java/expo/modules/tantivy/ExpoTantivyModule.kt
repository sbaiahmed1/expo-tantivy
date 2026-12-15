package expo.modules.tantivy

import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID
import uniffi.expo_tantivy.SearchException
import uniffi.expo_tantivy.TantivyIndex
import uniffi.expo_tantivy.libraryVersion

class ExpoTantivyModule : Module() {
  /**
   * One per module instance. A JS reload creates a new module instance, so this tells the
   * indexes of the current runtime from those a previous runtime left open.
   */
  private val runtimeId = UUID.randomUUID().toString()

  override fun definition() = ModuleDefinition {
    Name("ExpoTantivy")

    Function("libraryVersion") {
      libraryVersion()
    }

    AsyncFunction("openIndex") { path: String, fields: List<FieldRecord> ->
      val dir = IndexPaths.resolve(appContext, path)
      val defs = fields.map { it.toFFI() }
      val index = try {
        TantivyIndex.open(dir, defs)
      } catch (e: SearchException.Locked) {
        // Take the writer over only from an index a previous JS runtime left open (after a
        // reload) or that JS already dropped. A second open in this runtime is a real conflict.
        when (IndexRegistry.takeOverWriter(dir, runtimeId)) {
          IndexRegistry.TakeOver.NOBODY -> throw TantivyErrors.from(e)
          IndexRegistry.TakeOver.SAME_RUNTIME -> throw TantivyException(
            "ERR_TANTIVY_LOCKED",
            "this index is already open in the app; reuse that handle or close() it first",
          )
          IndexRegistry.TakeOver.DONE -> {
            Log.i("ExpoTantivy", "took over the writer of $dir from a previous JS runtime")
            TantivyErrors.map { TantivyIndex.open(dir, defs) }
          }
        }
      } catch (e: Throwable) {
        throw TantivyErrors.from(e)
      }
      TantivyIndexObject(appContext, index, dir, runtimeId).also { IndexRegistry.register(it) }
    }

    AsyncFunction("deleteIndex") { path: String ->
      val dir = IndexPaths.resolve(appContext, path)
      IndexRegistry.closeWriter(dir)
      File(dir).deleteRecursively()
      Unit
    }

    OnDestroy {
      IndexRegistry.closeAll(runtimeId)
    }

    Class("Index", TantivyIndexObject::class) {
      // Expo's Kotlin builder requires a constructor for a SharedObject class. Indexes are opened
      // with the async openIndex() so the disk work stays off the JS thread.
      Constructor { -> notConstructible() }

      Property("path") { o: TantivyIndexObject -> o.path }

      AsyncFunction("upsert") { o: TantivyIndexObject, docsJson: String ->
        TantivyErrors.map { o.index.upsert(docsJson).toInt() }
      }
      AsyncFunction("delete") { o: TantivyIndexObject, ids: List<String> ->
        TantivyErrors.map { o.index.delete(ids) }
      }
      AsyncFunction("clear") { o: TantivyIndexObject ->
        TantivyErrors.map { o.index.clear() }
      }
      AsyncFunction("commit") { o: TantivyIndexObject ->
        TantivyErrors.map { o.index.commit() }
      }
      AsyncFunction("rollback") { o: TantivyIndexObject ->
        TantivyErrors.map { o.index.rollback() }
      }
      AsyncFunction("count") { o: TantivyIndexObject ->
        o.index.numDocs().toDouble()
      }
      AsyncFunction("search") { o: TantivyIndexObject, options: SearchRecord ->
        val result = TantivyErrors.map { o.index.search(options.toFFI()) }
        mapOf(
          "hits" to result.hits.map { hit ->
            mapOf(
              "id" to hit.id,
              "score" to hit.score.toDouble(),
              "docJson" to hit.docJson,
              "highlights" to hit.highlights.map { h ->
                mapOf(
                  "field" to h.field,
                  "fragment" to h.fragment,
                  "ranges" to h.ranges.map { listOf(it.start.toInt(), it.end.toInt()) },
                )
              },
            )
          },
          "total" to result.total.toDouble(),
          "tookMs" to result.tookMs,
        )
      }
      AsyncFunction("closeWriter") { o: TantivyIndexObject ->
        TantivyErrors.map { o.index.closeWriter() }
      }
    }
  }
}

private fun notConstructible(): TantivyIndexObject =
  throw TantivyException("ERR_TANTIVY_INVALID_QUERY", "use openIndex() to open an index")
