// Time. A Clock is the one source of truth for the current time of a session (seconds, in the
// dataset's own time base). A Ticker advances it once per animation frame and hands every
// subscriber a FrameContext, so all widgets (canvas plots, 3D scenes, sound) see the same moment.
// Seeks are announced (`jumped`) so consumers can drop stale state and skip "events crossed".

export type ClockListener = (c: Clock) => void;

export class Clock {
  t = 0;
  rate = 1;
  playing = false;
  t0 = 0;
  t1 = 1;
  /** time at the previous tick: consumers use (prevT, t] to catch events crossed this frame */
  prevT = 0;
  /** bumped on every seek, so consumers can detect jumps cheaply */
  seekGen = 0;
  /** paused because some required data is missing at the playhead (set by widgets that need it) */
  stalled = false;

  private seekL = new Set<ClockListener>();
  private stateL = new Set<ClockListener>();
  private last = -1;

  setRange(t0: number, t1: number) { this.t0 = t0; this.t1 = Math.max(t0 + 1e-3, t1); this.emitState(); }

  /** Advance from an animation-frame timestamp (ms). Returns the elapsed wall seconds. */
  tick(nowMs: number): number {
    const dt = this.last < 0 ? 0 : Math.max(0, Math.min(0.25, (nowMs - this.last) / 1000));
    this.last = nowMs;
    this.prevT = this.t;
    if (this.playing && !this.stalled) {
      this.t += dt * this.rate;
      if (this.t >= this.t1) { this.t = this.t1; this.playing = false; this.emitState(); }
    }
    return dt;
  }

  seek(t: number) {
    this.t = Math.max(this.t0, Math.min(this.t1, t));
    this.prevT = this.t;
    this.seekGen++;
    for (const f of this.seekL) f(this);
    this.emitState();
  }
  play() { if (this.t >= this.t1) this.seek(this.t0); this.playing = true; this.emitState(); }
  pause() { this.playing = false; this.emitState(); }
  toggle() { this.playing ? this.pause() : this.play(); }
  setRate(r: number) { this.rate = r; this.emitState(); }
  setStalled(s: boolean) { if (this.stalled !== s) { this.stalled = s; this.emitState(); } }

  onSeek(f: ClockListener) { this.seekL.add(f); return () => { this.seekL.delete(f); }; }
  /** play/pause, rate, range, seek, stall: the coarse changes a UI re-renders for */
  onState(f: ClockListener) { this.stateL.add(f); return () => { this.stateL.delete(f); }; }
  private emitState() { for (const f of this.stateL) f(this); }
}

/** What a frame subscriber gets: the time now, the previous frame's, and whether a seek happened between. */
export type FrameContext = {
  t: number; prevT: number; dt: number; rate: number; playing: boolean;
  /** true on the first frame after a seek: don't trigger events in (prevT, t] */
  jumped: boolean;
};

/**
 * Drives a clock from requestAnimationFrame and calls frame subscribers in order (lower `order`
 * first). It runs only while something is subscribed. Use `step(ms)` to drive it by hand (tests,
 * hidden pages, or an external loop such as a 3D renderer's).
 */
export class Ticker {
  private subs: { f: (c: FrameContext) => void; order: number }[] = [];
  private raf = 0;
  private lastSeekGen = -1;
  /** set when an external loop (e.g. react-three-fiber) calls step() itself; use setExternal() */
  external = false;
  /** hand the loop to an external driver (true) or take it back (false) */
  setExternal(on: boolean) {
    this.external = on;
    if (on && this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
    if (!on) this.start();
  }
  constructor(readonly clock: Clock) {}
  subscribe(f: (c: FrameContext) => void, order = 0) {
    const s = { f, order };
    this.subs.push(s); this.subs.sort((a, b) => a.order - b.order);
    this.start();
    return () => { this.subs = this.subs.filter((x) => x !== s); };
  }
  step(ms: number) {
    const c = this.clock, dt = c.tick(ms);
    const jumped = c.seekGen !== this.lastSeekGen; this.lastSeekGen = c.seekGen;
    const f: FrameContext = { t: c.t, prevT: jumped ? c.t : c.prevT, dt, rate: c.rate, playing: c.playing && !c.stalled, jumped };
    for (const s of this.subs.slice()) s.f(f);
  }
  private start() {
    if (this.raf || this.external || typeof requestAnimationFrame === "undefined") return;
    const loop = (ms: number) => { this.raf = 0; if (!this.subs.length || this.external) return; this.step(ms); this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
  }
}

/** Format seconds as h:mm:ss.s (or m:ss.s). */
export function fmtTime(s: number, digits = 1): string {
  const sign = s < 0 ? "-" : ""; s = Math.abs(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const ss = sec.toFixed(digits).padStart(digits ? 3 + digits : 2, "0");
  return sign + (h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`);
}
