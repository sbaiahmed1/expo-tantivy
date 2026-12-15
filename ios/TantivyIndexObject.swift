import ExpoModulesCore

/// The JS handle for one open index. When JS drops it, the write lock is released so the
/// folder can be opened again.
public final class TantivyIndexObject: SharedObject {
  let index: TantivyIndex
  let path: String
  /// Which module instance (that is, which JS runtime) opened it. A reload makes a new one.
  let runtimeID: UUID
  /// Set once JS has dropped it, while its writer may still be closing.
  private(set) var released = false

  init(index: TantivyIndex, path: String, runtimeID: UUID) {
    self.index = index
    self.path = path
    self.runtimeID = runtimeID
    super.init()
  }

  override public func sharedObjectDidRelease() {
    super.sharedObjectDidRelease()
    released = true
    // closeWriter waits for background merges, so keep it off the calling thread. Stay in the
    // registry until the writer is closed, so an open in between can still take the writer over.
    DispatchQueue.global(qos: .utility).async { [self] in
      try? index.closeWriter()
      IndexRegistry.shared.unregister(self)
    }
  }
}

/// Every index open in this process, by folder. Lets a new JS runtime (after a reload) take the
/// writer from an index its predecessor left open, while a second open within one runtime still
/// fails with Locked.
final class IndexRegistry {
  static let shared = IndexRegistry()

  enum TakeOver {
    /// No index of this process holds the folder: the lock belongs to someone else.
    case nobody
    /// A live index of the same runtime holds it: a real conflict.
    case sameRuntime
    /// The holders belonged to older runtimes (or were dropped) and their writers are closed.
    case done
  }

  private final class WeakRef {
    weak var object: TantivyIndexObject?
    init(_ object: TantivyIndexObject) { self.object = object }
  }

  private let lock = NSLock()
  private var byPath: [String: [WeakRef]] = [:]

  func register(_ object: TantivyIndexObject) {
    lock.lock(); defer { lock.unlock() }
    byPath[object.path, default: []].removeAll { $0.object == nil }
    byPath[object.path, default: []].append(WeakRef(object))
  }

  func unregister(_ object: TantivyIndexObject) {
    lock.lock(); defer { lock.unlock() }
    byPath[object.path]?.removeAll { $0.object == nil || $0.object === object }
  }

  /// Called when an open of `path` by `runtimeID` hit Locked.
  func takeOverWriter(at path: String, for runtimeID: UUID) -> TakeOver {
    lock.lock()
    let objects = (byPath[path] ?? []).compactMap(\.object)
    if objects.isEmpty {
      lock.unlock()
      return .nobody
    }
    if objects.contains(where: { $0.runtimeID == runtimeID && !$0.released }) {
      lock.unlock()
      return .sameRuntime
    }
    byPath[path] = nil
    lock.unlock()
    for object in objects {
      try? object.index.closeWriter()
    }
    return .done
  }

  /// Closes the writers of every index open on `path`, from any runtime (for deleteIndex).
  func closeWriter(at path: String) {
    lock.lock()
    let objects = (byPath.removeValue(forKey: path) ?? []).compactMap(\.object)
    lock.unlock()
    for object in objects {
      try? object.index.closeWriter()
    }
  }

  /// Closes the writers that `runtimeID` opened. Only its own: a new runtime may already have
  /// opened the same folders by the time the old module is destroyed.
  func closeAll(of runtimeID: UUID) {
    lock.lock()
    var objects: [TantivyIndexObject] = []
    for (path, refs) in byPath {
      let mine = refs.compactMap(\.object).filter { $0.runtimeID == runtimeID }
      objects += mine
      byPath[path] = refs.filter { ref in ref.object.map { $0.runtimeID != runtimeID } ?? false }
    }
    lock.unlock()
    for object in objects {
      try? object.index.closeWriter()
    }
  }
}
