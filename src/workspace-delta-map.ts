const deletedValue = Symbol("deleted workspace delta value");

type DeltaMapValue<V> = V | typeof deletedValue;
type DeltaSetValue = true | typeof deletedValue;

export interface MutableWorkspaceDeltaMap<K, V> extends ReadonlyMap<K, V> {
  set(key: K, value: V): this;
  delete(key: K): boolean;
}

export interface MutableWorkspaceDeltaSet<T> extends ReadonlySet<T> {
  add(value: T): this;
  delete(value: T): boolean;
}

export interface WorkspaceDeltaCompaction {
  readonly didCompact: boolean;
  readonly compactedEntries: number;
}

/** Copy-on-write map that materializes its bounded delta chain on demand. */
export class WorkspaceDeltaMap<K, V>
  implements MutableWorkspaceDeltaMap<K, V>, WorkspaceDeltaCompaction
{
  private readonly changes = new Map<K, DeltaMapValue<V>>();
  private readonly reinserted = new Set<K>();
  private readonly depth: number;
  private readonly parent: ReadonlyMap<K, V>;
  readonly didCompact: boolean;
  readonly compactedEntries: number;

  constructor(parent: ReadonlyMap<K, V>) {
    if (parent instanceof WorkspaceDeltaMap && parent.depth >= 32) {
      const materialized = parent.materialize();
      this.parent = materialized;
      this.depth = 1;
      this.didCompact = true;
      this.compactedEntries = materialized.size;
    } else {
      this.parent = parent;
      this.depth = parent instanceof WorkspaceDeltaMap ? parent.depth + 1 : 1;
      this.didCompact = false;
      this.compactedEntries = 0;
    }
  }

  get size(): number {
    return this.materialize().size;
  }

  get(key: K): V | undefined {
    if (this.changes.has(key)) {
      const value = this.changes.get(key)!;
      return value === deletedValue ? undefined : value;
    }
    return this.parent.get(key);
  }

  has(key: K): boolean {
    if (this.changes.has(key)) return this.changes.get(key) !== deletedValue;
    return this.parent.has(key);
  }

  set(key: K, value: V): this {
    if (this.changes.get(key) === deletedValue) {
      this.changes.delete(key);
      this.reinserted.add(key);
    }
    this.changes.set(key, value);
    return this;
  }

  delete(key: K): boolean {
    const existed = this.has(key);
    if (existed) this.changes.set(key, deletedValue);
    return existed;
  }

  entries(): MapIterator<[K, V]> {
    return this.materialize().entries();
  }

  keys(): MapIterator<K> {
    return this.materialize().keys();
  }

  values(): MapIterator<V> {
    return this.materialize().values();
  }

  forEach(
    callbackfn: (value: V, key: K, map: ReadonlyMap<K, V>) => void,
    thisArg?: unknown,
  ): void {
    for (const [key, value] of this) callbackfn.call(thisArg, value, key, this);
  }

  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.entries();
  }

  private materialize(): Map<K, V> {
    const layers: WorkspaceDeltaMap<K, V>[] = [];
    const result = new Map(this.collectLayers(layers));
    for (const layer of layers) {
      for (const [key, value] of layer.changes) {
        if (value === deletedValue) result.delete(key);
        else {
          if (layer.reinserted.has(key)) result.delete(key);
          result.set(key, value);
        }
      }
    }
    return result;
  }

  private collectLayers(layers: WorkspaceDeltaMap<K, V>[]): ReadonlyMap<K, V> {
    const base =
      this.parent instanceof WorkspaceDeltaMap
        ? this.parent.collectLayers(layers)
        : this.parent;
    layers.push(this);
    return base;
  }
}

/** Copy-on-write set for task indexes that changes only a small owner closure. */
export class WorkspaceDeltaSet<T>
  implements MutableWorkspaceDeltaSet<T>, WorkspaceDeltaCompaction
{
  private readonly changes = new Map<T, DeltaSetValue>();
  private readonly reinserted = new Set<T>();
  private readonly depth: number;
  private readonly parent: ReadonlySet<T>;
  readonly didCompact: boolean;
  readonly compactedEntries: number;

  constructor(parent: ReadonlySet<T>) {
    if (parent instanceof WorkspaceDeltaSet && parent.depth >= 32) {
      const materialized = parent.materialize();
      this.parent = materialized;
      this.depth = 1;
      this.didCompact = true;
      this.compactedEntries = materialized.size;
    } else {
      this.parent = parent;
      this.depth = parent instanceof WorkspaceDeltaSet ? parent.depth + 1 : 1;
      this.didCompact = false;
      this.compactedEntries = 0;
    }
  }

  get size(): number {
    return this.materialize().size;
  }

  has(value: T): boolean {
    if (this.changes.has(value))
      return this.changes.get(value) !== deletedValue;
    return this.parent.has(value);
  }

  add(value: T): this {
    if (this.changes.get(value) === deletedValue) {
      this.changes.delete(value);
      this.reinserted.add(value);
    }
    this.changes.set(value, true);
    return this;
  }

  delete(value: T): boolean {
    const existed = this.has(value);
    if (existed) this.changes.set(value, deletedValue);
    return existed;
  }

  entries(): SetIterator<[T, T]> {
    return this.materialize().entries();
  }

  keys(): SetIterator<T> {
    return this.materialize().keys();
  }

  values(): SetIterator<T> {
    return this.materialize().values();
  }

  forEach(
    callbackfn: (value: T, value2: T, set: ReadonlySet<T>) => void,
    thisArg?: unknown,
  ): void {
    for (const value of this) callbackfn.call(thisArg, value, value, this);
  }

  [Symbol.iterator](): SetIterator<T> {
    return this.values();
  }

  private materialize(): Set<T> {
    const layers: WorkspaceDeltaSet<T>[] = [];
    const result = new Set(this.collectLayers(layers));
    for (const layer of layers) {
      for (const [value, present] of layer.changes) {
        if (present === deletedValue) result.delete(value);
        else {
          if (layer.reinserted.has(value)) result.delete(value);
          result.add(value);
        }
      }
    }
    return result;
  }

  private collectLayers(layers: WorkspaceDeltaSet<T>[]): ReadonlySet<T> {
    const base =
      this.parent instanceof WorkspaceDeltaSet
        ? this.parent.collectLayers(layers)
        : this.parent;
    layers.push(this);
    return base;
  }
}

export function workspaceDeltaMetrics(values: readonly unknown[]): {
  readonly compactions: number;
  readonly entries: number;
} {
  const collections = values.filter(
    (value): value is WorkspaceDeltaCompaction =>
      typeof value === "object" &&
      value !== null &&
      "didCompact" in value &&
      "compactedEntries" in value,
  );
  return {
    compactions: collections.filter(({ didCompact }) => didCompact).length,
    entries: collections.reduce(
      (total, { compactedEntries }) => total + compactedEntries,
      0,
    ),
  };
}
