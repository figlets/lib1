// A grain synthesizer for dense point events (spikes): each grain is a short decaying sine with
// its own pitch, level, stereo pan and start time, synthesized in an AudioWorklet so thousands of
// grains per second cost almost nothing. Positioning is done by the caller (pan + level from the
// event's place relative to the camera), matching the "what you are near is loud" rule.
import type { AudioBus } from "./audio";

const WORKLET = `
class GrainProc extends AudioWorkletProcessor {
  constructor() {
    super();
    this.g = [];            // active grains: {start, ph, dph, amp, decay, l, r}
    this.q = [];            // pending, sorted by start (in frames)
    this.port.onmessage = (e) => {
      const a = e.data; // Float32Array of [time, freq, amp, pan, decay] * n
      for (let i = 0; i + 4 < a.length; i += 5) {
        const pan = a[i + 3], th = (pan + 1) * Math.PI / 4;
        this.q.push({ start: Math.round(a[i] * sampleRate), ph: 0, dph: 2 * Math.PI * a[i + 1] / sampleRate,
          amp: a[i + 2], decay: Math.exp(-1 / (a[i + 4] * sampleRate)), l: Math.cos(th), r: Math.sin(th) });
      }
      this.q.sort((x, y) => x.start - y.start);
    };
  }
  process(_in, outs) {
    const L = outs[0][0], R = outs[0][1] || outs[0][0], n = L.length, f0 = currentFrame;
    while (this.q.length && this.q[0].start < f0 + n) this.g.push(this.q.shift());
    if (this.q.length > 20000) this.q.splice(0, this.q.length - 20000);
    for (let k = this.g.length - 1; k >= 0; k--) {
      const g = this.g[k];
      let i0 = Math.max(0, g.start - f0);
      for (let i = i0; i < n; i++) {
        const s = Math.sin(g.ph) * g.amp;
        L[i] += s * g.l; R[i] += s * g.r;
        g.ph += g.dph; g.amp *= g.decay;
      }
      if (g.amp < 1e-4) this.g.splice(k, 1);
    }
    return true;
  }
}
registerProcessor("ss-grains", GrainProc);
`;

/** the worklet module is added once per AudioContext (registering the processor twice throws) */
const modules = new WeakMap<BaseAudioContext, Promise<void>>();
function addModule(ctx: BaseAudioContext) {
  let p = modules.get(ctx);
  if (!p) { p = ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }))); modules.set(ctx, p); }
  return p;
}

export class GrainSynth {
  private node: AudioWorkletNode | null = null;
  private buf: number[] = [];
  readonly output: GainNode | null = null;
  gain = 1;

  constructor(private bus: AudioBus, readonly channel = "main") {
    bus.channel(channel);
    bus.whenReady(async (ctx) => {
      await addModule(ctx);
      this.node = new AudioWorkletNode(ctx, "ss-grains", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      const g = ctx.createGain(); g.gain.value = this.gain;
      this.node.connect(g).connect(bus.channelNode(channel));
      (this as any).output = g;
    });
  }
  get ready() { return !!this.node; }
  /** Queue a grain at AudioContext time `when`. `decay` is the 1/e time in seconds. */
  add(when: number, freq: number, amp: number, pan: number, decay = 0.006) {
    if (!this.node) return;
    this.buf.push(when, freq, amp, Math.max(-1, Math.min(1, pan)), decay);
  }
  /** Send queued grains to the worklet (call once per frame). */
  flush() {
    if (!this.node || !this.buf.length) return;
    this.node.port.postMessage(Float32Array.from(this.buf));
    this.buf.length = 0;
  }
  setGain(g: number) { this.gain = g; if (this.output) this.output.gain.setTargetAtTime(g, this.output.context.currentTime, 0.05); }
}
