import ExpoModulesCore

// What JS sends. src/ExpoTantivyModule.ts builds these from the friendlier public API.

struct FieldRecord: Record {
  @Field var name: String = ""
  @Field var kind: String = ""
  @Field var stored: Bool = false
  @Field var boost: Double?
  @Field var language: String?
  @Field var fullWordTypos: Bool?

  func toFFI() throws -> FieldDef {
    let k: FieldKind
    switch kind {
    case "id": k = .id
    case "text": k = .text
    case "keyword": k = .keyword
    case "number": k = .number
    case "date": k = .date
    case "bool": k = .bool
    default: throw TantivyErrors.invalidArgument("unknown field type \"\(kind)\" for \"\(name)\"")
    }
    return FieldDef(name: name, kind: k, stored: stored, boost: boost.map(Float.init), language: language, fullWordTypos: fullWordTypos)
  }
}

struct FilterRecord: Record {
  /// "equals", "boolEquals" or "range"
  @Field var type: String = ""
  @Field var field: String = ""
  @Field var value: String?
  @Field var boolValue: Bool?
  @Field var min: Double?
  @Field var max: Double?

  func toFFI() throws -> Filter {
    switch type {
    case "equals":
      guard let value else { throw TantivyErrors.invalidArgument("filter on \"\(field)\" needs a value") }
      return .equals(field: field, value: value)
    case "boolEquals":
      guard let boolValue else { throw TantivyErrors.invalidArgument("filter on \"\(field)\" needs true or false") }
      return .boolEquals(field: field, value: boolValue)
    case "range":
      return .range(field: field, min: min, max: max)
    default:
      throw TantivyErrors.invalidArgument("unknown filter type \"\(type)\"")
    }
  }
}

struct SearchRecord: Record {
  @Field var query: String = ""
  @Field var fields: [String]?
  /// "off", "auto" or "distance" (with maxTypos)
  @Field var fuzzy: String = "off"
  @Field var maxTypos: Int = 0
  @Field var prefix: Bool = false
  @Field var limit: Int = 20
  @Field var offset: Int = 0
  @Field var filters: [FilterRecord] = []
  @Field var highlightFields: [String]?
  @Field var highlightMaxChars: Int?

  func toFFI() throws -> SearchOptions {
    let f: Fuzzy
    switch fuzzy {
    case "off": f = .off
    case "auto": f = .auto
    case "distance":
      guard (0...2).contains(maxTypos) else { throw TantivyErrors.invalidArgument("fuzzy must be 0, 1 or 2") }
      f = .distance(maxTypos: UInt8(maxTypos))
    default: throw TantivyErrors.invalidArgument("unknown fuzzy mode \"\(fuzzy)\"")
    }
    // Checked here as well as in JS: an out-of-range UInt32(...) would crash the app.
    guard let lim = UInt32(exactly: limit), let off = UInt32(exactly: offset) else {
      throw TantivyErrors.invalidArgument("limit and offset must be whole numbers from 0")
    }
    var highlight: HighlightOptions?
    if let hf = highlightFields, !hf.isEmpty {
      var chars: UInt32?
      if let m = highlightMaxChars {
        guard let c = UInt32(exactly: m) else { throw TantivyErrors.invalidArgument("maxChars must be a positive whole number") }
        chars = c
      }
      highlight = HighlightOptions(fields: hf, maxChars: chars)
    }
    return SearchOptions(
      query: query, fields: fields, fuzzy: f, prefix: prefix, limit: lim, offset: off,
      filters: try filters.map { try $0.toFFI() }, highlight: highlight)
  }
}
