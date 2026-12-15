package expo.modules.tantivy

import expo.modules.kotlin.AppContext
import expo.modules.kotlin.sharedobjects.SharedObject
import java.lang.ref.WeakReference
import kotlin.concurrent.thread
import uniffi.expo_tantivy.TantivyIndex

/**
 * The JS handle for one open index. When JS drops it, the write lock is released and the Rust
 * object freed. [runtimeId] says which module instance (that is, which JS runtime) opened it.
 */
class TantivyIndexObject(
  appContext: AppContext,
  val index: TantivyIndex,
  val path: String,
  val runtimeId: String,
) : SharedObject(appContext) {
  /** Set once JS has dropped it, while its writer may still be closing. */
  @Volatile var released = false
    private set

  override fun sharedObjectDidRelease() {
    super.sharedObjectDidRelease()
    released = true
    // closeWriter waits for background merges, so keep it off the calling thread. Stay in the
    // registry until the writer is closed, so an open in between can still take the writer over.
    thread(name = "expo-tantivy-release") {
      runCatching { index.closeWriter() }
      IndexRegistry.unregister(this)
      index.close()
    }
  }
}

/**
 * Every index open in this process, by folder. Lets a new JS runtime (after a reload) take the
 * writer from an index its predecessor left open, while a second open within one runtime still
 * fails with Locked.
 */
object IndexRegistry {
  enum class TakeOver {
    /** No index of this process holds the folder: the lock belongs to someone else. */
    NOBODY,
    /** A live index of the same runtime holds it: a real conflict. */
    SAME_RUNTIME,
    /** The holders belonged to older runtimes (or were dropped) and their writers are closed. */
    DONE,
  }

  private val byPath = mutableMapOf<String, MutableList<WeakReference<TantivyIndexObject>>>()

  @Synchronized
  fun register(o: TantivyIndexObject) {
    val list = byPath.getOrPut(o.path) { mutableListOf() }
    list.removeAll { it.get() == null }
    list.add(WeakReference(o))
  }

  @Synchronized
  fun unregister(o: TantivyIndexObject) {
    byPath[o.path]?.removeAll { it.get() == null || it.get() === o }
  }

  /** Called when an open of [path] by [runtimeId] hit Locked. */
  fun takeOverWriter(path: String, runtimeId: String): TakeOver {
    val objects = synchronized(this) {
      val live = byPath[path].orEmpty().mapNotNull { it.get() }
      when {
        live.isEmpty() -> return TakeOver.NOBODY
        live.any { it.runtimeId == runtimeId && !it.released } -> return TakeOver.SAME_RUNTIME
        else -> live.also { byPath.remove(path) }
      }
    }
    objects.forEach { runCatching { it.index.closeWriter() } }
    return TakeOver.DONE
  }

  /** Closes the writers of every index open on [path], from any runtime (for deleteIndex). */
  fun closeWriter(path: String) {
    val objects = synchronized(this) { byPath.remove(path).orEmpty().mapNotNull { it.get() } }
    objects.forEach { runCatching { it.index.closeWriter() } }
  }

  /**
   * Closes the writers that [runtimeId] opened. Only its own: a new runtime may already have
   * opened the same folders by the time the old module is destroyed.
   */
  fun closeAll(runtimeId: String) {
    val objects = synchronized(this) {
      val mine = byPath.values.flatMap { list -> list.mapNotNull { it.get() } }.filter { it.runtimeId == runtimeId }
      byPath.values.forEach { list -> list.removeAll { it.get()?.runtimeId?.let { id -> id == runtimeId } ?: true } }
      mine
    }
    objects.forEach { runCatching { it.index.closeWriter() } }
  }
}
