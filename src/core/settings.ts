// Settings: a small typed set of controls for a widget, remembered in this browser (unless a spec says
// `persist: false`). Widgets read `settings.v.<key>` (each frame if they like) or `useSettings()`.
// The controls are rendered by @figlets/lib1/layout (SettingsPopover); this is the model only.
import { useSyncExternalStore } from "react";

export type SettingSpec = {
  key: string; label: string; hint?: string;
  /** hide this control unless the predicate holds (e.g. only for one display mode) */
  showIf?: (v: Record<string, any>) => boolean;
  /** remember the value in this browser across reloads (default true); false = for this visit only */
  persist?: boolean;
} & (
  | { type: "select"; options: { value: string; label: string }[] | (() => { value: string; label: string }[]); default: string }
  | { type: "toggle"; default: boolean }
  | { type: "range"; min: number; max: number; step: number; default: number; format?: (v: number) => string }
  | { type: "button"; run: () => void }
  | { type: "heading" }
);

const KEY = (id: string) => `figlets-settings:${id}`;
const loadSaved = (id: string): Record<string, any> => { try { return JSON.parse(globalThis.localStorage?.getItem(KEY(id)) ?? "{}"); } catch { return {}; } };

export class Settings<V extends Record<string, any> = Record<string, any>> {
  v: V;
  private ls = new Set<(key: string, v: V) => void>();
  private version = 0;
  constructor(readonly id: string, readonly title: string, readonly specs: SettingSpec[]) {
    const d: Record<string, any> = {}, saved = loadSaved(id);
    for (const s of specs) if ("default" in s) d[s.key] = s.persist !== false && s.key in saved ? saved[s.key] : s.default;
    this.v = d as V;
  }
  private save() {
    const out: Record<string, any> = {};
    for (const s of this.specs) if ("default" in s && s.persist !== false) out[s.key] = (this.v as Record<string, any>)[s.key];
    try { globalThis.localStorage?.setItem(KEY(this.id), JSON.stringify(out)); } catch { /* storage unavailable */ }
  }
  private emit(key: string) { this.version++; this.v = { ...this.v }; for (const f of [...this.ls]) f(key, this.v); }
  /** Add a control once its options are known (e.g. one toggle per probe); restores a saved value. */
  addSpec(spec: SettingSpec, at = this.specs.length) {
    if (this.specs.some((s) => s.key === spec.key)) return;
    this.specs.splice(at, 0, spec);
    if ("default" in spec) {
      const saved = loadSaved(this.id);
      (this.v as Record<string, any>)[spec.key] = spec.persist !== false && spec.key in saved ? saved[spec.key] : spec.default;
    }
    this.emit(spec.key);
  }
  set<K extends keyof V & string>(key: K, value: V[K]) {
    if (this.v[key] === value) return;
    (this.v as Record<string, any>)[key] = value;
    this.save(); this.emit(key);
  }
  reset() { for (const s of this.specs) if ("default" in s) this.set(s.key as any, s.default as any); }
  onChange(f: (key: string, v: V) => void) { this.ls.add(f); return () => { this.ls.delete(f); }; }
  /** for useSyncExternalStore */
  readonly subscribe = (f: () => void) => this.onChange(() => f());
  readonly snapshot = () => this.v;
}

/** The current values; re-renders when any changes. */
export function useSettings<V extends Record<string, any>>(s: Settings<V>): V {
  return useSyncExternalStore(s.subscribe, s.snapshot, s.snapshot);
}
