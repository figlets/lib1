// Spatial audio bus. Every layer that makes sound owns one or more sources placed in the 3D
// scene; the listener rides on the camera, so what you fly close to is what you hear.
import * as THREE from "three";

/** A named mixer channel: every sound is routed through one, so it can be muted or turned down. */
export type AudioChannel = { id: string; label: string; muted: boolean; volume: number; node: GainNode | null };

export class AudioBus {
  ctx: AudioContext | null = null;
  master: GainNode | null = null;
  /** mixer channels, in the order they were first used */
  readonly channels = new Map<string, AudioChannel>();
  private chLs = new Set<() => void>();
  private noiseBuf: AudioBuffer | null = null;
  private pending: ((ctx: AudioContext) => void)[] = [];
  muted = false;
  volume = 0.8;
  /** distance (scene units) at which a source is at full level */
  refDistance = 12;

  /** Create/resume the AudioContext; must be called from a user gesture the first time. */
  async start() {
    if (!this.ctx) {
      const ctx = new AudioContext({ latencyHint: "interactive" });
      this.ctx = ctx;
      this.master = ctx.createGain();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12; comp.ratio.value = 4;
      this.master.connect(comp).connect(ctx.destination);
      this.applyVolume();
      const n = ctx.sampleRate * 2, b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
      this.noiseBuf = b;
      for (const f of this.pending) f(ctx);
      this.pending = [];
    }
    if (this.ctx.state !== "running") await this.ctx.resume();
  }
  get running() { return this.ctx?.state === "running"; }
  get now() { return this.ctx?.currentTime ?? 0; }
  get noise() { return this.noiseBuf!; }

  setMuted(m: boolean) { this.muted = m; this.applyVolume(); this.emit(); }
  setVolume(v: number) { this.volume = v; this.applyVolume(); this.emit(); }
  /** sound is on: the context runs and the master isn't muted */
  get on() { return this.running && !this.muted; }
  /** Turn sound on (starting the context; call from a click) or off. */
  async toggle() {
    if (!this.running) { this.muted = false; await this.start(); this.applyVolume(); this.emit(); return; }
    this.setMuted(!this.muted);
  }
  private stLs = new Set<() => void>();
  /** called when running / muted / volume change */
  onState(f: () => void) { this.stLs.add(f); return () => { this.stLs.delete(f); }; }
  private emit() { for (const f of this.stLs) f(); }
  private applyVolume() { if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.03); }

  /** Run f once the context exists (immediately if it already does). */
  whenReady(f: (ctx: AudioContext) => void) { this.ctx ? f(this.ctx) : this.pending.push(f); }

  /** A positional source on mixer `channel`. Connect sounds to `.input`; move it with `.setPosition`. */
  source(pos: THREE.Vector3, gain = 1, channel = "main"): SpatialSource { return new SpatialSource(this, pos, gain, channel); }

  // ------------------------------------------------------------------ mixer channels
  /** Register (or look up) a channel; its mute/volume is remembered in this browser. */
  channel(id: string, label = id): AudioChannel {
    let c = this.channels.get(id);
    if (!c) {
      let saved: { muted?: boolean; volume?: number } = {};
      try { saved = JSON.parse(localStorage.getItem("figlets-mixer") ?? "{}")[id] ?? {}; } catch { /* storage unavailable */ }
      c = { id, label, muted: !!saved.muted, volume: saved.volume ?? 1, node: null };
      this.channels.set(id, c);
      for (const f of this.chLs) f();
    }
    return c;
  }
  /** The channel's gain node (created once the AudioContext exists), feeding the master. */
  channelNode(id: string): GainNode {
    const c = this.channel(id);
    if (!c.node) {
      c.node = this.ctx!.createGain();
      c.node.gain.value = c.muted ? 0 : c.volume;
      c.node.connect(this.master!);
    }
    return c.node;
  }
  setChannel(id: string, o: { muted?: boolean; volume?: number }) {
    const c = this.channel(id);
    if (o.muted !== undefined) c.muted = o.muted;
    if (o.volume !== undefined) c.volume = o.volume;
    if (c.node && this.ctx) c.node.gain.setTargetAtTime(c.muted ? 0 : c.volume, this.ctx.currentTime, 0.03);
    try {
      const all = JSON.parse(localStorage.getItem("figlets-mixer") ?? "{}");
      all[id] = { muted: c.muted, volume: c.volume };
      localStorage.setItem("figlets-mixer", JSON.stringify(all));
    } catch { /* ignore */ }
    for (const f of this.chLs) f();
  }
  onChannels(f: () => void) { this.chLs.add(f); return () => { this.chLs.delete(f); }; }

  private fwd = new THREE.Vector3(); private up = new THREE.Vector3();
  /** Call each frame: the listener follows the camera. */
  updateListener(cam: THREE.Camera) {
    const ctx = this.ctx; if (!ctx) return;
    const L = ctx.listener, p = cam.getWorldPosition(new THREE.Vector3());
    cam.getWorldDirection(this.fwd); this.up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    const t = ctx.currentTime;
    if (L.positionX) {
      L.positionX.setTargetAtTime(p.x, t, 0.02); L.positionY.setTargetAtTime(p.y, t, 0.02); L.positionZ.setTargetAtTime(p.z, t, 0.02);
      L.forwardX.setTargetAtTime(this.fwd.x, t, 0.02); L.forwardY.setTargetAtTime(this.fwd.y, t, 0.02); L.forwardZ.setTargetAtTime(this.fwd.z, t, 0.02);
      L.upX.setTargetAtTime(this.up.x, t, 0.02); L.upY.setTargetAtTime(this.up.y, t, 0.02); L.upZ.setTargetAtTime(this.up.z, t, 0.02);
    } else {
      (L as any).setPosition(p.x, p.y, p.z);
      (L as any).setOrientation(this.fwd.x, this.fwd.y, this.fwd.z, this.up.x, this.up.y, this.up.z);
    }
  }
}

export class SpatialSource {
  input!: GainNode;
  panner!: PannerNode;
  private pos: THREE.Vector3;
  constructor(readonly bus: AudioBus, pos: THREE.Vector3, readonly gain = 1, readonly channel = "main") {
    this.pos = pos.clone();
    bus.channel(channel);
    bus.whenReady((ctx) => {
      this.input = ctx.createGain(); this.input.gain.value = gain;
      this.panner = new PannerNode(ctx, {
        panningModel: "HRTF", distanceModel: "inverse", refDistance: bus.refDistance, rolloffFactor: 1.2, maxDistance: 10000,
        positionX: this.pos.x, positionY: this.pos.y, positionZ: this.pos.z,
      });
      this.input.connect(this.panner).connect(bus.channelNode(channel));
    });
  }
  get ready() { return !!this.input; }
  setPosition(p: THREE.Vector3) {
    this.pos.copy(p);
    if (!this.panner) return;
    const t = this.bus.now;
    this.panner.positionX.setTargetAtTime(p.x, t, 0.02); this.panner.positionY.setTargetAtTime(p.y, t, 0.02); this.panner.positionZ.setTargetAtTime(p.z, t, 0.02);
  }

  // ---------------------------------------------------------------- one-shot synth helpers
  /** Sine/other tone with a short attack/release envelope. */
  tone(freq: number, dur: number, level = 0.3, type: OscillatorType = "sine", at = this.bus.now) {
    if (!this.ready) return;
    const ctx = this.bus.ctx!, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(level, at + 0.005);
    g.gain.setValueAtTime(level, at + Math.max(0.005, dur - 0.01)); g.gain.linearRampToValueAtTime(0, at + dur);
    o.connect(g).connect(this.input); o.start(at); o.stop(at + dur + 0.02);
  }
  /** Filtered noise burst. */
  noise(dur: number, level = 0.2, opts: { type?: BiquadFilterType; freq?: number; q?: number; attack?: number } = {}, at = this.bus.now) {
    if (!this.ready) return;
    const ctx = this.bus.ctx!, s = ctx.createBufferSource(), g = ctx.createGain();
    s.buffer = this.bus.noise; s.loop = true;
    const f = ctx.createBiquadFilter(); f.type = opts.type ?? "allpass"; f.frequency.value = opts.freq ?? 1000; f.Q.value = opts.q ?? 0.7;
    const a = opts.attack ?? 0.003;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(level, at + a);
    g.gain.exponentialRampToValueAtTime(Math.max(1e-4, level * 0.5), at + dur * 0.8); g.gain.linearRampToValueAtTime(0, at + dur);
    s.connect(f).connect(g).connect(this.input);
    s.start(at, Math.random() * 1.5); s.stop(at + dur + 0.02);
  }
  /** Short percussive click / pluck (decaying sine). */
  click(freq = 2000, level = 0.25, decay = 0.02, at = this.bus.now) {
    if (!this.ready) return;
    const ctx = this.bus.ctx!, o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(freq, at); o.frequency.exponentialRampToValueAtTime(freq * 0.5, at + decay * 3);
    g.gain.setValueAtTime(level, at); g.gain.exponentialRampToValueAtTime(1e-4, at + decay * 4);
    o.connect(g).connect(this.input); o.start(at); o.stop(at + decay * 4 + 0.02);
  }
}

/** A continuous tone (a few detuned partials) whose level and pitch you modulate every frame. */
export class ToneVoice {
  private g: GainNode | null = null;
  private oscs: OscillatorNode[] = [];
  constructor(src: SpatialSource, private partials: { ratio: number; level: number; type?: OscillatorType }[] = [{ ratio: 1, level: 1 }], private freq = 440) {
    src.bus.whenReady((ctx) => {
      const run = () => {
        if (!src.ready) { requestAnimationFrame(run); return; }
        this.g = ctx.createGain(); this.g.gain.value = 0; this.g.connect(src.input);
        for (const p of this.partials) {
          const o = ctx.createOscillator(), pg = ctx.createGain();
          o.type = p.type ?? "sine"; o.frequency.value = this.freq * p.ratio; pg.gain.value = p.level;
          o.connect(pg).connect(this.g); o.start(); this.oscs.push(o);
        }
      };
      run();
    });
  }
  set(level: number, freq?: number, tau = 0.04) {
    if (!this.g) return;
    const t = this.g.context.currentTime;
    this.g.gain.setTargetAtTime(level, t, tau);
    if (freq !== undefined && freq !== this.freq) {
      this.freq = freq;
      this.oscs.forEach((o, i) => o.frequency.setTargetAtTime(freq * this.partials[i].ratio, t, tau));
    }
  }
}

/** A continuous noise texture whose level/brightness you modulate every frame (e.g. a rolling wheel). */
export class NoiseVoice {
  private g: GainNode | null = null;
  private f: BiquadFilterNode | null = null;
  constructor(src: SpatialSource, type: BiquadFilterType = "bandpass", freq = 800, q = 1.5) {
    src.bus.whenReady((ctx) => {
      const run = () => {
        if (!src.ready) { requestAnimationFrame(run); return; }
        const s = ctx.createBufferSource(); s.buffer = src.bus.noise; s.loop = true;
        this.f = ctx.createBiquadFilter(); this.f.type = type; this.f.frequency.value = freq; this.f.Q.value = q;
        this.g = ctx.createGain(); this.g.gain.value = 0;
        s.connect(this.f).connect(this.g).connect(src.input); s.start();
      };
      run();
    });
  }
  set(level: number, freq?: number, tau = 0.03) {
    if (!this.g || !this.f) return;
    const t = this.g.context.currentTime;
    this.g.gain.setTargetAtTime(level, t, tau);
    if (freq !== undefined) this.f.frequency.setTargetAtTime(freq, t, tau);
  }
}
