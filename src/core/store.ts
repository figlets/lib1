// A tiny external store and selection store, read in React with useSyncExternalStore. Use them for
// state several widgets share (which units are selected, the focused trial, a display mode) without
// a state library.
import { useSyncExternalStore } from "react";

export type Store<T> = {
  get(): T;
  set(next: T | ((prev: T) => T)): void;
  subscribe(f: () => void): () => void;
};

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const ls = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      const v = typeof next === "function" ? (next as (p: T) => T)(value) : next;
      if (Object.is(v, value)) return;
      value = v; for (const f of [...ls]) f();
    },
    subscribe: (f) => { ls.add(f); return () => { ls.delete(f); }; },
  };
}

/** Read a store (or a derived value of it) in a component; re-renders when it changes. */
export function useStore<T, S = T>(store: Store<T>, select?: (v: T) => S): S {
  const get = () => (select ? select(store.get()) : (store.get() as unknown as S));
  return useSyncExternalStore(store.subscribe, get, get);
}

/**
 * An ordered selection of ids (e.g. units): the first is "focused", the rest are compared with it.
 * `max` caps how many stay selected (oldest non-focused dropped first).
 */
export type Selection<Id> = Store<Id[]> & {
  focus(id: Id | null): void;
  toggle(id: Id, add?: boolean): void;
  has(id: Id): boolean;
  clear(): void;
};
export function createSelection<Id>(max = 2): Selection<Id> {
  const s = createStore<Id[]>([]);
  return {
    ...s,
    focus: (id) => s.set(id === null ? [] : [id]),
    toggle: (id, add = false) => s.set((cur) => {
      if (cur.includes(id)) return cur.filter((x) => x !== id);
      if (!add || !cur.length) return [id];
      const rest = [...cur.slice(1), id];               // keep the focus, add after it, drop the oldest beyond max
      return [cur[0], ...rest.slice(-Math.max(0, max - 1))];
    }),
    has: (id) => s.get().includes(id),
    clear: () => s.set([]),
  };
}
