// Keeps an HTMLVideoElement locked to the session clock using per-frame timestamps (frame i was
// captured at session time frameTimes[i]). Plays natively within the browser's playbackRate
// range; outside it (very slow or very fast playback) it pauses and seeks frame by frame.
import { bisectRight } from "../core/index";

export type VideoSyncOptions = { url: string; frameTimes?: Float64Array | null; fps?: number };

export class VideoSync {
  readonly video: HTMLVideoElement;
  frameTimes: Float64Array | null;
  fps: number;
  private lastSeekTarget = -1;
  private seekBusy = false;
  status: "loading" | "ready" | "buffering" | "out-of-range" | "error" = "loading";
  nativeMin = 0.25;
  nativeMax = 2;
  error = "";

  constructor(o: VideoSyncOptions) {
    this.frameTimes = o.frameTimes ?? null;
    this.fps = o.fps ?? 60;
    const v = document.createElement("video");
    v.crossOrigin = "anonymous";
    v.muted = true; v.playsInline = true; v.preload = "metadata";
    v.src = o.url;
    v.addEventListener("loadedmetadata", () => {
      if (this.frameTimes && v.duration > 0) this.fps = this.frameTimes.length / v.duration;
      this.status = "ready";
    });
    v.addEventListener("seeked", () => { this.seekBusy = false; });
    v.addEventListener("error", () => { this.status = "error"; this.error = v.error?.message ?? "video error"; });
    this.video = v;
  }

  /** Video-file time showing the frame captured at session time t (NaN if outside the recording). */
  videoTime(t: number): number {
    const ft = this.frameTimes;
    if (!ft) return t;
    if (t < ft[0] || t > ft[ft.length - 1] + 1 / this.fps) return NaN;
    const i = Math.max(0, bisectRight(ft, t));
    return (i + 0.5) / this.fps;
  }
  /** Session time of the frame currently on screen. */
  shownTime(): number {
    const ft = this.frameTimes; if (!ft) return this.video.currentTime;
    const i = Math.min(ft.length - 1, Math.max(0, Math.floor(this.video.currentTime * this.fps)));
    return ft[i];
  }

  update(t: number, rate: number, playing: boolean) {
    const v = this.video;
    if (this.status === "error" || this.status === "loading") return;
    const vt = this.videoTime(t);
    if (!(vt >= 0)) { this.status = "out-of-range"; if (!v.paused) v.pause(); return; }
    // native playback only near real time: decoding 60 fps video at 16× would swamp the decoder
    const native = playing && rate >= this.nativeMin && rate <= this.nativeMax;
    if (native) {
      if (Math.abs(v.playbackRate - rate) > 1e-3) v.playbackRate = rate;
      const drift = v.currentTime - vt;
      if (v.paused) { v.currentTime = vt; v.play().catch(() => {}); }
      else if (Math.abs(drift) > Math.max(0.25, 0.25 * rate)) { if (!v.seeking) v.currentTime = vt; }
      else if (Math.abs(drift) > 0.04) v.playbackRate = Math.max(0.0625, Math.min(16, rate * (1 - Math.max(-0.1, Math.min(0.1, drift)))));
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(vt - this.lastSeekTarget) > 0.5 / this.fps && !this.seekBusy) {
        this.lastSeekTarget = vt; this.seekBusy = true;
        v.currentTime = vt;
      }
    }
    this.status = v.readyState < 2 || v.seeking ? "buffering" : "ready";
  }

  /** Start loading data (call once visible). */
  activate() { if (this.video.preload !== "auto") { this.video.preload = "auto"; this.video.load(); } }
}
