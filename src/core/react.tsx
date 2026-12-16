// React bindings: one <FigletsProvider> per app holds the clock and its ticker; widgets find them
// with hooks. Fast-changing time stays out of React state: canvas/3D/audio code reads it in
// useClockFrame; components re-render only for coarse clock changes (useClockState) or at a
// throttled rate (useTime).
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Clock, Ticker, type FrameContext } from "./clock";
import type { Resource, LoadState } from "./data/tracks";

type Ctx = { clock: Clock; ticker: Ticker };
const FigletsContext = createContext<Ctx | null>(null);

/** Provides the shared clock. Pass your own `clock` to control it from outside React. */
export function FigletsProvider({ clock, children }: { clock?: Clock; children: ReactNode }) {
  const value = useMemo(() => { const c = clock ?? new Clock(); return { clock: c, ticker: new Ticker(c) }; }, [clock]);
  return <FigletsContext.Provider value={value}>{children}</FigletsContext.Provider>;
}
function useCtx() {
  const c = useContext(FigletsContext);
  if (!c) throw new Error("figlets: wrap the app in <FigletsProvider>");
  return c;
}
export const useClock = () => useCtx().clock;
export const useTicker = () => useCtx().ticker;

/** Coarse clock state (playing, rate, range, stalled); re-renders only when these change or on seek. */
export function useClockState() {
  const clock = useClock();
  const snap = useRef({ playing: clock.playing, rate: clock.rate, t0: clock.t0, t1: clock.t1, stalled: clock.stalled, seekGen: clock.seekGen });
  const sub = useMemo(() => (f: () => void) => clock.onState(() => {
    snap.current = { playing: clock.playing, rate: clock.rate, t0: clock.t0, t1: clock.t1, stalled: clock.stalled, seekGen: clock.seekGen }; f();
  }), [clock]);
  return useSyncExternalStore(sub, () => snap.current, () => snap.current);
}

/** The current time, updated at most `hz` times per second (for text like "12:34.5"). */
export function useTime(hz = 10) {
  const ticker = useTicker();
  const [t, setT] = useState(ticker.clock.t);
  useEffect(() => {
    let last = -Infinity;
    return ticker.subscribe((f) => { const now = performance.now(); if (f.jumped || now - last > 1000 / hz) { last = now; setT(f.t); } }, 100);
  }, [ticker, hz]);
  return t;
}

/**
 * Run `fn` every animation frame with the shared FrameContext (draw a canvas, move a 3D object,
 * trigger sounds for events crossed in (prevT, t]). `order` sorts subscribers (lower first).
 */
export function useClockFrame(fn: (f: FrameContext) => void, order = 0) {
  const ticker = useTicker(), ref = useRef(fn);
  ref.current = fn;
  useEffect(() => ticker.subscribe((f) => ref.current(f), order), [ticker, order]);
}

/** A Resource's load state; starts loading it if `load` is true (default). */
export function useResource<R extends Resource>(r: R | null | undefined, load = true): LoadState & { ready: boolean } {
  const sub = useMemo(() => (f: () => void) => (r ? r.onChange(() => f()) : () => {}), [r]);
  const get = () => r?.state ?? IDLE;
  const state = useSyncExternalStore(sub, get, get);
  useEffect(() => { if (r && load) r.load(); }, [r, load]);
  return { ...state, ready: state.status === "ready" };
}
const IDLE: LoadState = { status: "idle" };
