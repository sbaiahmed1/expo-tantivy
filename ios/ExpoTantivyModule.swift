import ExpoModulesCore

public class ExpoTantivyModule: Module {
  /// One per module instance. A JS reload creates a new module instance, so this tells the
  /// indexes of the current runtime from those a previous runtime left open.
  private let runtimeID = UUID()

  public func definition() -> ModuleDefinition {
    Name("ExpoTantivy")

    Function("libraryVersion") { () -> String in
      libraryVersion()
    }

    AsyncFunction("openIndex") { (path: String, fields: [FieldRecord]) throws -> TantivyIndexObject in
      let dir = try IndexPaths.resolve(path)
      let defs = try fields.map { try $0.toFFI() }
      let index: TantivyIndex
      do {
        index = try TantivyIndex.open(path: dir, fields: defs)
      } catch SearchError.Locked(let message) {
        // Take the writer over only from an index a previous JS runtime left open (after a
        // reload) or that JS already dropped. A second open in this runtime is a real conflict.
        switch IndexRegistry.shared.takeOverWriter(at: dir, for: runtimeID) {
        case .nobody:
          throw TantivyErrors.locked(message)
        case .sameRuntime:
          throw TantivyErrors.locked("this index is already open in the app; reuse that handle or close() it first")
        case .done:
          NSLog("[expo-tantivy] took over the writer of %@ from a previous JS runtime", dir)
          index = try TantivyErrors.map { try TantivyIndex.open(path: dir, fields: defs) }
        }
      } catch {
        throw TantivyErrors.from(error)
      }
      let object = TantivyIndexObject(index: index, path: dir, runtimeID: runtimeID)
      IndexRegistry.shared.register(object)
      return object
    }

    AsyncFunction("deleteIndex") { (path: String) throws in
      let dir = try IndexPaths.resolve(path)
      IndexRegistry.shared.closeWriter(at: dir)
      if FileManager.default.fileExists(atPath: dir) {
        try FileManager.default.removeItem(atPath: dir)
      }
    }

    OnDestroy {
      IndexRegistry.shared.closeAll(of: runtimeID)
    }

    Class("Index", TantivyIndexObject.self) {
      // Same as Android, where Expo requires a constructor. Indexes are opened with the async
      // openIndex() so the disk work stays off the JS thread.
      Constructor { () throws -> TantivyIndexObject in
        throw TantivyErrors.invalidArgument("use openIndex() to open an index")
      }

      Property("path") { (o: TantivyIndexObject) in o.path }

      AsyncFunction("upsert") { (o: TantivyIndexObject, docsJson: String) throws -> Int in
        Int(try TantivyErrors.map { try o.index.upsert(docsJson: docsJson) })
      }
      AsyncFunction("delete") { (o: TantivyIndexObject, ids: [String]) throws in
        try TantivyErrors.map { try o.index.delete(ids: ids) }
      }
      AsyncFunction("clear") { (o: TantivyIndexObject) throws in
        try TantivyErrors.map { try o.index.clear() }
      }
      AsyncFunction("commit") { (o: TantivyIndexObject) throws in
        try TantivyErrors.map { try o.index.commit() }
      }
      AsyncFunction("rollback") { (o: TantivyIndexObject) throws in
        try TantivyErrors.map { try o.index.rollback() }
      }
      AsyncFunction("count") { (o: TantivyIndexObject) -> Double in
        Double(o.index.numDocs())
      }
      AsyncFunction("search") { (o: TantivyIndexObject, options: SearchRecord) throws -> [String: Any] in
        let result = try TantivyErrors.map { try o.index.search(options: try options.toFFI()) }
        return [
          "hits": result.hits.map { hit in
            [
              "id": hit.id,
              "score": Double(hit.score),
              "docJson": hit.docJson,
              "highlights": hit.highlights.map { h in
                [
                  "field": h.field,
                  "fragment": h.fragment,
                  "ranges": h.ranges.map { [Int($0.start), Int($0.end)] },
                ] as [String: Any]
              },
            ] as [String: Any]
          },
          "total": Double(result.total),
          "tookMs": result.tookMs,
        ]
      }
      AsyncFunction("closeWriter") { (o: TantivyIndexObject) throws in
        try TantivyErrors.map { try o.index.closeWriter() }
      }
    }
  }
}
