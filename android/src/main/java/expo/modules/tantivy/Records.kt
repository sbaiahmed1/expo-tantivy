package expo.modules.tantivy

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import uniffi.expo_tantivy.FieldDef
import uniffi.expo_tantivy.FieldKind
import uniffi.expo_tantivy.Filter
import uniffi.expo_tantivy.Fuzzy
import uniffi.expo_tantivy.HighlightOptions
import uniffi.expo_tantivy.SearchOptions

// What JS sends. src/ExpoTantivyModule.ts builds these from the friendlier public API.

class FieldRecord : Record {
  @Field val name: String = ""
  @Field val kind: String = ""
  @Field val stored: Boolean = false
  @Field val boost: Double? = null
  @Field val language: String? = null
  @Field val fullWordTypos: Boolean? = null

  fun toFFI(): FieldDef {
    val k = when (kind) {
      "id" -> FieldKind.ID
      "text" -> FieldKind.TEXT
      "keyword" -> FieldKind.KEYWORD
      "number" -> FieldKind.NUMBER
      "date" -> FieldKind.DATE
      "bool" -> FieldKind.BOOL
      else -> throw TantivyErrors.invalidArgument("unknown field type \"$kind\" for \"$name\"")
    }
    return FieldDef(name, k, stored, boost?.toFloat(), language, fullWordTypos)
  }
}

class FilterRecord : Record {
  /** "equals", "boolEquals" or "range" */
  @Field val type: String = ""
  @Field val field: String = ""
  @Field val value: String? = null
  @Field val boolValue: Boolean? = null
  @Field val min: Double? = null
  @Field val max: Double? = null

  fun toFFI(): Filter = when (type) {
    "equals" -> Filter.Equals(field, value ?: throw TantivyErrors.invalidArgument("filter on \"$field\" needs a value"))
    "boolEquals" -> Filter.BoolEquals(field, boolValue ?: throw TantivyErrors.invalidArgument("filter on \"$field\" needs true or false"))
    "range" -> Filter.Range(field, min, max)
    else -> throw TantivyErrors.invalidArgument("unknown filter type \"$type\"")
  }
}

class SearchRecord : Record {
  @Field val query: String = ""
  @Field val fields: List<String>? = null
  /** "off", "auto" or "distance" (with maxTypos) */
  @Field val fuzzy: String = "off"
  @Field val maxTypos: Int = 0
  @Field val prefix: Boolean = false
  @Field val limit: Int = 20
  @Field val offset: Int = 0
  @Field val filters: List<FilterRecord> = emptyList()
  @Field val highlightFields: List<String>? = null
  @Field val highlightMaxChars: Int? = null

  fun toFFI(): SearchOptions {
    val f = when (fuzzy) {
      "off" -> Fuzzy.Off
      "auto" -> Fuzzy.Auto
      "distance" -> {
        if (maxTypos !in 0..2) throw TantivyErrors.invalidArgument("fuzzy must be 0, 1 or 2")
        Fuzzy.Distance(maxTypos.toUByte())
      }
      else -> throw TantivyErrors.invalidArgument("unknown fuzzy mode \"$fuzzy\"")
    }
    // Checked here as well as in JS: Int.toUInt() would silently wrap a negative number.
    if (limit < 0 || offset < 0) throw TantivyErrors.invalidArgument("limit and offset must be whole numbers from 0")
    val highlight = highlightFields?.takeIf { it.isNotEmpty() }?.let { hf ->
      val chars = highlightMaxChars?.let {
        if (it < 0) throw TantivyErrors.invalidArgument("maxChars must be a positive whole number")
        it.toUInt()
      }
      HighlightOptions(hf, chars)
    }
    return SearchOptions(query, fields, f, prefix, limit.toUInt(), offset.toUInt(), filters.map { it.toFFI() }, highlight)
  }
}
