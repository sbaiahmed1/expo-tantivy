/** Stemming languages for `text` fields. */
export type Language =
  | 'ar' | 'da' | 'de' | 'el' | 'en' | 'es' | 'fi' | 'fr' | 'hu'
  | 'it' | 'nl' | 'no' | 'pt' | 'ro' | 'ru' | 'sv' | 'ta' | 'tr';

export type FieldSpec =
  /** The unique key of a document. Always stored. Exactly one per schema. */
  | { type: 'id' }
  /** Full text: split into words, lowercased, accents removed, optionally stemmed. */
  | {
      type: 'text';
      stored?: boolean;
      boost?: number;
      language?: Language;
      /**
       * With a `language`: also index the words unstemmed, so a typo that changes the stem
       * still matches (`vegtables` finds `vegetables`). Makes the index bigger. Default `true`.
       */
      fullWordTypos?: boolean;
    }
  /** One exact value (or an array of them), for filters such as tags or categories. */
  | { type: 'keyword'; stored?: boolean }
  | { type: 'number'; stored?: boolean }
  /** A `Date` or milliseconds since 1970. Comes back as milliseconds. */
  | { type: 'date'; stored?: boolean }
  | { type: 'bool'; stored?: boolean };

export type Schema = Record<string, FieldSpec>;

export type OpenIndexOptions = {
  /**
   * A relative path such as `'search/notes'` lives in a folder the OS doesn't back up
   * (Application Support on iOS, `noBackupFilesDir` on Android). An absolute path or a
   * `file://` URL is used as given.
   */
  path: string;
  schema: Schema;
};

/** A document to index. Keys that aren't in the schema are ignored. */
export type IndexDocument = Record<string, unknown>;

/** Narrows results without changing their score. */
export type FilterValue =
  /** `keyword` or `id` field equals this value. */
  | string
  /** `bool` field is true or false. */
  | boolean
  /** `number` or `date` field lies between `gte` and `lte`, both included. */
  | { gte?: number | Date; lte?: number | Date };

export type SearchOptions = {
  /** What the user typed. An empty string lists every document that passes the filters. */
  query: string;
  /** Text fields to search. Defaults to every text field. */
  fields?: string[];
  /**
   * Typo tolerance. `'auto'` (the default) allows none up to 3 letters, 1 from 4 letters and 2
   * from 8. A number allows that many typos (0 to 2) in every word.
   */
  fuzzy?: 'off' | 'auto' | 0 | 1 | 2;
  /** Treat the last word as unfinished, for search as you type. Defaults to false. */
  prefix?: boolean;
  /** Every entry must match. */
  filter?: Record<string, FilterValue>;
  /** Results per page, 1 to 1000. Defaults to 20. */
  limit?: number;
  offset?: number;
  /** Stored text fields to return highlighted passages for. */
  highlight?: { fields: string[]; maxChars?: number };
};

export type HighlightedText = {
  text: string;
  /** Matches as `[start, end)` offsets into `text`, in UTF-16 units, so `text.slice` works. */
  ranges: [number, number][];
};

export type SearchHit<D = IndexDocument> = {
  id: string;
  score: number;
  /** The stored fields. Dates are milliseconds since 1970. */
  doc: D;
  highlights: Record<string, HighlightedText>;
};

export type SearchResults<D = IndexDocument> = {
  hits: SearchHit<D>[];
  /** How many documents matched in all, not only on this page. */
  total: number;
  tookMs: number;
};
