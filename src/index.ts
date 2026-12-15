import ExpoTantivy, { NativeField, NativeFilter, NativeIndex } from './ExpoTantivyModule';
import type {
  FilterValue,
  IndexDocument,
  OpenIndexOptions,
  Schema,
  SearchOptions,
  SearchResults,
} from './types';

export * from './types';
export { TantivyErrorCode, isTantivyError } from './errors';

/**
 * An open search index. Writes (`upsert`, `delete`, `clear`) become visible to `search` only
 * after `commit`. Every method runs off the JavaScript thread.
 */
export class SearchIndex<D extends IndexDocument = IndexDocument> {
  /** @internal */
  constructor(private readonly native: NativeIndex) {}

  /** The resolved folder of the index on disk. */
  get path(): string {
    return this.native.path;
  }

  /**
   * Adds documents, replacing any with the same id. All or nothing: one bad document rejects the
   * whole batch. Returns how many were queued.
   */
  upsert(docs: D | D[]): Promise<number> {
    return this.native.upsert(JSON.stringify(docs, datesAsMillis));
  }

  delete(ids: string | string[]): Promise<void> {
    return this.native.delete(Array.isArray(ids) ? ids : [ids]);
  }

  /** Removes every document (after the next commit). */
  clear(): Promise<void> {
    return this.native.clear();
  }

  /** Saves pending writes and makes them visible to search. */
  commit(): Promise<void> {
    return this.native.commit();
  }

  /** Drops writes made since the last commit. */
  rollback(): Promise<void> {
    return this.native.rollback();
  }

  /** How many documents search can see, as of the last commit. */
  count(): Promise<number> {
    return this.native.count();
  }

  async search(options: SearchOptions): Promise<SearchResults<D>> {
    const { fuzzy = 'auto', limit = 20, offset = 0 } = options;
    checkInt('limit', limit, 1, 1000);
    checkInt('offset', offset, 0, 2 ** 32 - 1);
    if (options.highlight?.maxChars !== undefined) {
      checkInt('highlight.maxChars', options.highlight.maxChars, 1, 2 ** 32 - 1);
    }
    let mode: 'off' | 'auto' | 'distance';
    let maxTypos = 0;
    if (fuzzy === 'off' || fuzzy === 'auto') {
      mode = fuzzy;
    } else if (fuzzy === 0 || fuzzy === 1 || fuzzy === 2) {
      mode = 'distance';
      maxTypos = fuzzy;
    } else {
      throw new TypeError(`fuzzy must be 'off', 'auto', 0, 1 or 2, got ${String(fuzzy)}`);
    }

    const result = await this.native.search({
      query: options.query,
      fields: options.fields,
      fuzzy: mode,
      maxTypos,
      prefix: options.prefix ?? false,
      limit,
      offset,
      filters: Object.entries(options.filter ?? {}).map(([field, v]) => toFilter(field, v)),
      highlightFields: options.highlight?.fields,
      highlightMaxChars: options.highlight?.maxChars,
    });
    return {
      total: result.total,
      tookMs: result.tookMs,
      hits: result.hits.map((h) => ({
        id: h.id,
        score: h.score,
        doc: JSON.parse(h.docJson) as D,
        highlights: Object.fromEntries(
          h.highlights.map((x) => [x.field, { text: x.fragment, ranges: x.ranges }])
        ),
      })),
    };
  }

  /**
   * Releases the folder's write lock and the native index. The object can't be used afterwards.
   * Uncommitted writes are lost.
   */
  async close(): Promise<void> {
    await this.native.closeWriter();
    this.native.release();
  }

  /** Closes the index and deletes its folder. */
  async destroy(): Promise<void> {
    const path = this.native.path;
    await this.close();
    await ExpoTantivy.deleteIndex(path);
  }
}

/**
 * Opens the index at `path`, creating it if needed. If an index already exists there, `schema`
 * must match the one it was created with (boosts may change); otherwise this rejects with
 * `ERR_TANTIVY_SCHEMA_MISMATCH`.
 */
export async function openIndex<D extends IndexDocument = IndexDocument>(
  options: OpenIndexOptions
): Promise<SearchIndex<D>> {
  const native = await ExpoTantivy.openIndex(options.path, toFields(options.schema));
  return new SearchIndex<D>(native);
}

/** Deletes the index folder at `path` (resolved as in `openIndex`). Closes it first if open. */
export function deleteIndex(path: string): Promise<void> {
  return ExpoTantivy.deleteIndex(path);
}

/** The module and tantivy versions, for bug reports. */
export function libraryVersion(): string {
  return ExpoTantivy.libraryVersion();
}

function toFields(schema: Schema): NativeField[] {
  return Object.entries(schema).map(([name, spec]) => {
    if (spec.type === 'id') {
      return { name, kind: 'id', stored: true };
    }
    if (spec.type === 'text') {
      return { name, kind: 'text', stored: spec.stored ?? false, boost: spec.boost, language: spec.language, fullWordTypos: spec.fullWordTypos };
    }
    return { name, kind: spec.type, stored: spec.stored ?? false };
  });
}

function toFilter(field: string, v: FilterValue): NativeFilter {
  if (typeof v === 'string') {
    return { type: 'equals', field, value: v };
  }
  if (typeof v === 'boolean') {
    return { type: 'boolEquals', field, boolValue: v };
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return { type: 'range', field, min: toNumber(v.gte), max: toNumber(v.lte) };
  }
  throw new TypeError(`filter.${field} must be a string, a boolean or { gte, lte }`);
}

function toNumber(v: number | Date | undefined): number | undefined {
  return v instanceof Date ? v.getTime() : v;
}

function checkInt(name: string, v: number, min: number, max: number) {
  if (!Number.isInteger(v) || v < min || v > max) {
    throw new RangeError(`${name} must be a whole number from ${min} to ${max}, got ${v}`);
  }
}

// JSON.stringify turns a Date into an ISO string before a replacer sees it; read the original.
function datesAsMillis(this: Record<string, unknown>, key: string, value: unknown) {
  const original = this[key];
  return original instanceof Date ? original.getTime() : value;
}
