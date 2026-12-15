/** The `code` of every error the module rejects with. The same on iOS and Android. */
export const TantivyErrorCode = {
  /** The schema passed to `openIndex` is not valid. */
  InvalidSchema: 'ERR_TANTIVY_INVALID_SCHEMA',
  /** The folder holds an index created with a different schema. Use a new path or `deleteIndex`. */
  SchemaMismatch: 'ERR_TANTIVY_SCHEMA_MISMATCH',
  /** A document in `upsert` has a missing id or a value of the wrong type. */
  InvalidDocument: 'ERR_TANTIVY_INVALID_DOCUMENT',
  /** The search options are not valid, for example an unknown field. */
  InvalidQuery: 'ERR_TANTIVY_INVALID_QUERY',
  /** Another open index (in this or another process) is writing to the folder. */
  Locked: 'ERR_TANTIVY_LOCKED',
  /** The index was closed for writing; search still works. */
  Closed: 'ERR_TANTIVY_CLOSED',
  /** The path is empty or tries to leave the module's folder with `..`. */
  InvalidPath: 'ERR_TANTIVY_INVALID_PATH',
  /** Reading or writing the index files failed. */
  Io: 'ERR_TANTIVY_IO',
  /** A bug in expo-tantivy. Please report it with the message. */
  Internal: 'ERR_TANTIVY_INTERNAL',
} as const;

// The const and the type share a name on purpose: TantivyErrorCode.Locked is a TantivyErrorCode.
// eslint-disable-next-line @typescript-eslint/no-redeclare
export type TantivyErrorCode = (typeof TantivyErrorCode)[keyof typeof TantivyErrorCode];

/** Whether `error` came from expo-tantivy, optionally with a given code. */
export function isTantivyError(
  error: unknown,
  code?: TantivyErrorCode
): error is Error & { code: TantivyErrorCode } {
  if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') {
    return false;
  }
  return code ? error.code === code : error.code.startsWith('ERR_TANTIVY_');
}
