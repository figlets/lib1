// Spatial sonification of the raw signal (ported from ephys-flythrough, now routed through the
// stage's audio bus). Each visible electrode is a source playing its channel as the signal reaches
// the probe; gain = visibility × 1/distance, equal-power pan by screen position.
// Optional continuous processing (no detection): derivative shape, ring-modulated carriers with pitch
// by depth / by screen position and several timbres (incl. one timbre per electrode column).
import * as THREE from "three";
import { type AudioBus } from "../../audio/index";
import type { RawProbeSource } from "./raw-source";

const WORKLET = `
class EphysPlayer extends AudioWorkletProcessor {
  constructor() {
    super(); this.N = 1 << 20; this.M = this.N - 1;
    this.L = new Float32Array(this.N); this.R = new Float32Array(this.N); this.w = 0; this.r = 0;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.type === "push") { const n = d.L.length; for (let i = 0; i < n; i++) { this.L[(this.w + i) & this.M] = d.L[i]; this.R[(this.w + i) & this.M] = d.R[i]; } this.w += n; }
      else if (d.type === "reset") { this.w = 0; this.r = 0; }
    };
  }
  process(inputs, outputs) {
    const out = outputs[0], oL = out[0], oR = out[1] || out[0], M = this.M;
    if (this.w - this.r > 0.25 * sampleRate) this.r = this.w - 0.06 * sampleRate; // fell behind: skip ahead
    for (let i = 0; i < oL.length; i++) {
      let l = 0, r = 0;
      if (this.r < this.w) { l = this.L[this.r & M]; r = this.R[this.r & M]; this.r++; }
      oL[i] = Math.tanh(l); oR[i] = Math.tanh(r); // soft limiter
    }
    return true;
  }
}
registerProcessor("ephys-player", EphysPlayer);`;

export type Shape = "raw" | "deriv";
export type Carrier = "none" | "fixed" | "depth" | "visible";
export type Timbre = "sine" | "organ" | "reed" | "bright" | "fm" | "noise" | "column";

const NGROUP = 48, F_LOW = 200, OCT = 3, TAB = 4096;
function makeTable(harm: [number, number][]) {
  const t = new Float32Array(TAB + 1); let s2 = 0;
  for (let i = 0; i <= TAB; i++) { let v = 0; for (const [n, a] of harm) v += a * Math.sin((2 * Math.PI * n * i) / TAB); t[i] = v; if (i < TAB) s2 += v * v; }
  const k = 1 / Math.sqrt(s2 / TAB); for (let i = 0; i <= TAB; i++) t[i] *= k; return t;
}
const TABLES: Record<string, Float32Array> = {
  sine: makeTable([[1, 1]]),
  organ: makeTable([1, 2, 3, 4, 5, 6].map((n) => [n, 1 / n] as [number, number])),
  reed: makeTable([1, 3, 5, 7, 9, 11].map((n) => [n, 1 / n] as [number, number])),
  bright: makeTable(Array.from({ length: 12 }, (_, i) => [i + 1, 1 / (i + 1)] as [number, number])),
};
const COL_TIMBRES: Timbre[] = ["sine", "reed", "fm", "noise"];

/** the worklet module is added once per AudioContext (registering the processor twice throws) */
const modules = new WeakMap<BaseAudioContext, Promise<void>>();

export class FlyAudio {
  ctx: AudioContext | null = null;
  node: AudioWorkletNode | null = null;
  private out: GainNode | null = null;
  vol = 1;
  /** distance (world units) at which an electrode plays at full level */
  refDist = 14;
  shape: Shape = "raw";
  carrier: Carrier = "depth";
  timbre: Timbre = "sine";
  audible = 0;
  private pos = 0;
  private N = 0;
  private gL = new Float32Array(0); private gR = new Float32Array(0);
  private pL = new Float32Array(0); private pR = new Float32Array(0);
  private sx = new Float32Array(0);
  private colOf = new Int32Array(0); private ncol = 1;
  private st: { key: string; med: Float32Array; ref: number } | null = null;
  private win = new Float32Array(0);
  private G = { ph: new Float64Array(0), phm: new Float64Array(0), z1: new Float64Array(0), z2: new Float64Array(0), bsx: new Float64Array(NGROUP), lo: -1, hi: 1 };
  private v = new THREE.Vector3(); private d = new THREE.Vector3(); private f = new THREE.Vector3();

  constructor(private src: RawProbeSource, bus: AudioBus) {
    bus.channel("raw");
    bus.whenReady(async (ctx) => {
      let m = modules.get(ctx);
      if (!m) { m = ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }))); modules.set(ctx, m); }
      await m;
      this.node = new AudioWorkletNode(ctx, "ephys-player", { numberOfInputs: 0, outputChannelCount: [2] });
      this.out = ctx.createGain(); this.out.gain.value = 1;
      this.node.connect(this.out).connect(bus.channelNode("raw"));
      this.ctx = ctx;
    });
  }
  /** silence (e.g. when the flythrough is hidden) */
  mute(m: boolean) { if (this.out && this.ctx) this.out.gain.setTargetAtTime(m ? 0 : 1, this.ctx.currentTime, 0.05); }

  configure(nch: number, xs: number[]) {
    const N = (this.N = nch);
    this.gL = new Float32Array(N); this.gR = new Float32Array(N); this.pL = new Float32Array(N); this.pR = new Float32Array(N); this.sx = new Float32Array(N);
    const X = [...new Set(xs)].sort((a, b) => a - b); this.ncol = X.length;
    this.colOf = Int32Array.from(xs, (x) => X.indexOf(x));
    const ng = NGROUP * this.ncol;
    this.G = { ph: new Float64Array(ng), phm: new Float64Array(ng), z1: new Float64Array(ng), z2: new Float64Array(ng), bsx: new Float64Array(NGROUP).fill(NaN), lo: -1, hi: 1 };
    this.st = null;
  }

  reset(head: number) { this.pos = head; this.node?.port.postMessage({ type: "reset" }); }

  /** Distance/visibility gains and stereo pan for every electrode (world positions) from the camera. */
  computeGains(camera: THREE.PerspectiveCamera, sites: THREE.Vector3[]) {
    camera.updateMatrixWorld(); camera.getWorldDirection(this.f);
    let n = 0;
    for (let c = 0; c < this.N; c++) {
      this.d.copy(sites[c]).sub(camera.position);
      const dist = Math.max(this.d.length(), 0.5); this.d.divideScalar(dist);
      let g = 0, pan = 0;
      if (this.d.dot(this.f) > 0) {
        this.v.copy(sites[c]).project(camera);
        const edge = Math.min(1 - Math.abs(this.v.x), 1 - Math.abs(this.v.y));
        g = Math.max(0, Math.min(1, edge / 0.08)) * Math.min(3, this.refDist / dist);
        pan = Math.max(-1, Math.min(1, this.v.x));
      }
      const th = ((pan + 1) * Math.PI) / 4;
      this.gL[c] = g * Math.cos(th); this.gR[c] = g * Math.sin(th); this.sx[c] = pan;
      if (g > 0.02) n++;
    }
    this.audible = n;
  }

  private noiseStats() {
    const s = this.src, key = `${s.hp}|${s.car}`;
    if (this.st?.key === key) return this.st;
    const k = Math.floor(this.pos / s.chunkRows), blk = s.chunk(k); if (!blk) return null;
    const C = s.nChannels, rows = blk.length / C, step = Math.max(1, Math.floor(rows / 3000)), n = Math.floor(rows / step);
    const med = new Float32Array(C), sig = new Float32Array(C), buf = new Float32Array(n);
    for (let c = 0; c < C; c++) {
      for (let i = 0; i < n; i++) buf[i] = blk[i * step * C + c];
      const m = buf.slice().sort()[n >> 1]; med[c] = m;
      for (let i = 0; i < n; i++) buf[i] = Math.abs(buf[i] - m);
      sig[c] = Math.max(1, buf.slice().sort()[n >> 1] / 0.6745);
    }
    return (this.st = { key, med, ref: sig.slice().sort()[C >> 1] });
  }

  private bandHz(band: number) {
    const t = this.carrier === "visible" ? (this.G.bsx[band] - this.G.lo) / Math.max(this.G.hi - this.G.lo, 0.05) : (band + 0.5) / NGROUP;
    return F_LOW * Math.pow(2, OCT * Math.max(0, Math.min(1, t || 0)));
  }

  /** Render audio up to ~60 ms (wall clock) ahead of the playhead and queue it. */
  push(head: number, playing: boolean, speed: number, fs: number, ord: Float32Array) {
    if (!this.node || !this.ctx || this.ctx.state !== "running") return;
    if (!playing) { this.pos = head; this.pL.set(this.gL); this.pR.set(this.gR); return; }
    const s = this.src, sr = this.ctx.sampleRate, ratio = (speed * fs) / sr, lead = 0.06 * speed * fs;
    const target = Math.min(s.nSamples - 3, head + lead);
    if (this.pos < head - 4 * lead - 64 || this.pos > target + 64) this.pos = head;
    const nA = Math.min(Math.floor((target - this.pos) / ratio), Math.floor(0.25 * sr)); if (nA <= 0) return;
    const st = this.noiseStats(); if (!st) return;
    const C = s.nChannels, p0 = this.pos, d0 = Math.floor(p0), d1 = Math.floor(p0 + (nA - 1) * ratio) + 1, m = d1 - d0 + 1;
    if (this.win.length < (m + 2) * C) this.win = new Float32Array((m + 2) * C * 2);
    if (!s.gather(d0 - 1, d1 + 1, this.win)) return;
    const W = this.win, car = this.carrier !== "none", byCol = car && this.timbre === "column", NC = byCol ? this.ncol : 1, G = car ? NGROUP * NC : 1;
    const GL = new Float32Array(G * m), GR = new Float32Array(G * m), x = new Float32Array(m + 2), active = new Uint8Array(G);
    const inv = 1 / st.ref, span = nA * ratio, deriv = this.shape === "deriv";
    let vlo = Infinity, vhi = -Infinity; const bS = new Float64Array(NGROUP), bW = new Float64Array(NGROUP);
    for (let c = 0; c < C; c++) {
      const l0 = this.pL[c], r0 = this.pR[c], l1 = this.gL[c], r1 = this.gR[c];
      const band = Math.min(NGROUP - 1, Math.floor((ord[c] * NGROUP) / C));
      if (l1 + r1 > 0.03) { const sx = this.sx[c]; vlo = Math.min(vlo, sx); vhi = Math.max(vhi, sx); bS[band] += sx * (l1 + r1); bW[band] += l1 + r1; }
      if (l0 + r0 + l1 + r1 < 1e-4) continue;
      const med = st.med[c];
      for (let j = 0; j < m + 2; j++) x[j] = (W[j * C + c] - med) * inv;
      const g = car ? band * NC + (byCol ? this.colOf[c] : 0) : 0, go = g * m; active[g] = 1;
      for (let j = 0; j < m; j++) {
        const y = deriv ? (x[j + 1] - x[j]) * 0.7 : x[j + 1];
        const f = Math.min(1, Math.max(0, (d0 + j - p0) / span));
        GL[go + j] += y * (l0 + (l1 - l0) * f); GR[go + j] += y * (r0 + (r1 - r0) * f);
      }
    }
    const B = this.G;
    if (vhi > vlo) { B.lo += (vlo - B.lo) * 0.15; B.hi += (vhi - B.hi) * 0.15; }
    for (let b = 0; b < NGROUP; b++) if (bW[b] > 0) { const t = bS[b] / bW[b]; B.bsx[b] = Number.isNaN(B.bsx[b]) ? t : B.bsx[b] + (t - B.bsx[b]) * 0.25; }
    // 1 mV -> 1.0 before the limiter; separate carriers per column add in power, so make up √NC
    const L = new Float32Array(nA), R = new Float32Array(nA), out = ((st.ref * s.uVPerCount) / 1000) * this.vol * Math.sqrt(NC);
    for (let g = 0; g < G; g++) {
      if (!active[g]) continue;
      const band = Math.floor(g / NC), timbre = byCol ? COL_TIMBRES[(g % NC) % 4] : this.timbre, tab = TABLES[timbre];
      const go = g * m, hz = car ? (this.carrier === "fixed" ? 500 : this.bandHz(band)) : 0, inc = hz / sr;
      let ph = B.ph[g], phm = B.phm[g], z1 = B.z1[g], z2 = B.z2[g], b0 = 0, a1 = 0, a2 = 0, nk = 0;
      if (timbre === "noise" && car) { // RBJ band-pass (0 dB peak), Q = 4, normalized to unit RMS
        const w0 = (2 * Math.PI * hz) / sr, al = Math.sin(w0) / 8, a0 = 1 + al;
        b0 = al / a0; a1 = (-2 * Math.cos(w0)) / a0; a2 = (1 - al) / a0; nk = Math.sqrt((4 * sr) / (Math.PI * hz));
      }
      for (let i = 0; i < nA; i++) {
        const u = p0 + i * ratio - d0, j = Math.floor(u), f = u - j;
        let vl = GL[go + j] * (1 - f) + GL[go + j + 1] * f, vr = GR[go + j] * (1 - f) + GR[go + j + 1] * f;
        if (car) {
          let cv: number;
          if (tab) { const q = ph * TAB, k = q | 0, r = q - k; cv = tab[k] * (1 - r) + tab[k + 1] * r; }
          else if (timbre === "fm") cv = Math.SQRT2 * Math.sin(2 * Math.PI * ph + 2.2 * Math.sin(2 * Math.PI * phm));
          else { const wn = (Math.random() * 2 - 1) * 1.7320508, yv = b0 * wn + z1; z1 = -a1 * yv + z2; z2 = -b0 * wn - a2 * yv; cv = yv * nk; }
          vl *= cv; vr *= cv;
          ph += inc; if (ph >= 1) ph -= 1; phm += inc * 1.4; if (phm >= 1) phm -= 1;
        }
        L[i] += vl * out; R[i] += vr * out;
      }
      B.ph[g] = ph; B.phm[g] = phm; B.z1[g] = z1; B.z2[g] = z2;
    }
    this.node.port.postMessage({ type: "push", L, R }, [L.buffer, R.buffer]);
    this.pos = p0 + nA * ratio;
    this.pL.set(this.gL); this.pR.set(this.gR);
  }
}
