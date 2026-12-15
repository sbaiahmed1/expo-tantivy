import { NativeModule, requireNativeModule, SharedObject } from 'expo';

// The raw native surface. The public API in index.ts wraps it; app code should not use it.

export type NativeField = {
  name: string;
  kind: 'id' | 'text' | 'keyword' | 'number' | 'date' | 'bool';
  stored: boolean;
  boost?: number;
  language?: string;
  fullWordTypos?: boolean;
};

export type NativeFilter = {
  type: 'equals' | 'boolEquals' | 'range';
  field: string;
  value?: string;
  boolValue?: boolean;
  min?: number;
  max?: number;
};

export type NativeSearchOptions = {
  query: string;
  fields?: string[];
  fuzzy: 'off' | 'auto' | 'distance';
  maxTypos: number;
  prefix: boolean;
  limit: number;
  offset: number;
  filters: NativeFilter[];
  highlightFields?: string[];
  highlightMaxChars?: number;
};

export type NativeSearchResult = {
  hits: {
    id: string;
    score: number;
    docJson: string;
    highlights: { field: string; fragment: string; ranges: [number, number][] }[];
  }[];
  total: number;
  tookMs: number;
};

export declare class NativeIndex extends SharedObject {
  readonly path: string;
  upsert(docsJson: string): Promise<number>;
  delete(ids: string[]): Promise<void>;
  clear(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  count(): Promise<number>;
  search(options: NativeSearchOptions): Promise<NativeSearchResult>;
  closeWriter(): Promise<void>;
}

declare class ExpoTantivyNativeModule extends NativeModule {
  libraryVersion(): string;
  openIndex(path: string, fields: NativeField[]): Promise<NativeIndex>;
  deleteIndex(path: string): Promise<void>;
  Index: typeof NativeIndex;
}

export default requireNativeModule<ExpoTantivyNativeModule>('ExpoTantivy');
