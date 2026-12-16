// What a rig camera recorded: a floating screen, connected by its view frustum to the camera body
// (which belongs to the rig), showing the video locked to the session clock. Nothing is fetched
// until the layer's element is switched on.
import * as THREE from "three";
import { Resource, fmtTime, type Series } from "../core/index";
import { VideoSync } from "./video";
import { textSprite } from "./three-util";
import type { StageFrame as FrameContext, Layer, Stage } from "./stage";
import type { TipContent } from "../layout/index";

class VideoResource extends Resource {
  sync: VideoSync | null = null;
  constructor(id: string, label: string, private getUrl: () => Promise<string | null>, private times: Series) { super(id, label, "video"); }
  protected async doLoad() {
    const url = await this.getUrl();
    if (!url) return false;
    await this.times.load();
    if (!this.times.ready) throw new Error("no frame times");
    this.sync = new VideoSync({ url, frameTimes: this.times.timestamps, fps: 60 });
    await new Promise<void>((res, rej) => {
      this.sync!.video.addEventListener("loadedmetadata", () => res(), { once: true });
      this.sync!.video.addEventListener("error", () => rej(new Error(this.sync!.video.error?.message ?? "video error")), { once: true });
    });
  }
}

export class VideoLayer implements Layer {
  readonly object = new THREE.Group();
  resources: Resource[];
  private res: VideoResource;
  private panel: THREE.Mesh;
  private panelMat: THREE.MeshBasicMaterial;
  private frustum: THREE.LineSegments;
  private status: THREE.Sprite;
  private statusText = "";
  private tex: THREE.VideoTexture | null = null;
  private W: number; private H: number;

  constructor(
    readonly id: string, readonly label: string, getUrl: () => Promise<string | null>, times: Series,
    private camPos: THREE.Vector3, panelPos: THREE.Vector3, width = 14, aspect = 1280 / 1024,
  ) {
    this.W = width; this.H = width / aspect;
    this.res = new VideoResource(id, label, getUrl, times);
    this.resources = [this.res, times];

    // panel
    this.panelMat = new THREE.MeshBasicMaterial({ color: "#0b0f15", toneMapped: false, side: THREE.DoubleSide });
    this.panel = new THREE.Mesh(new THREE.PlaneGeometry(this.W, this.H), this.panelMat);
    this.panel.position.copy(panelPos);
    this.object.add(this.panel);
    const frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(this.W, this.H)), new THREE.LineBasicMaterial({ color: "#3b4a5e" }));
    this.panel.add(frame);
    const title = textSprite(label, "#7f8ea3", 0.8); title.position.set(0, this.H / 2 + 0.8, 0); this.panel.add(title);
    this.status = textSprite(" ", "#9fb3c8", 0.9); this.status.position.set(0, 0, 0.05); this.panel.add(this.status);

    // frustum lines from lens to panel corners
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(8 * 3), 3));
    this.frustum = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: "#3b5a7e", transparent: true, opacity: 0.35 }));
    this.object.add(this.frustum);
  }

  attach(stage: Stage) {
    this.res.load();   // attach happens when the element is first switched on
    const tip = (what: string) => (): TipContent => {
      const sync = this.res.sync, st = this.res.state.status;
      const rows: [string, string][] = [];
      if (st === "absent") rows.push(["video", "not available for this session"]);
      else if (!sync) rows.push(["video", st === "error" ? `failed: ${this.res.state.error}` : "loading…"]);
      else {
        const v = sync.video, i = Math.floor(v.currentTime * sync.fps);
        rows.push(["format", `${v.videoWidth}×${v.videoHeight}, ${sync.fps.toFixed(0)} fps`]);
        rows.push(["frame", `${i.toLocaleString()} of ${(sync.frameTimes?.length ?? 0).toLocaleString()}`]);
        rows.push(["frame time", fmtTime(sync.shownTime(), 3)]);
        rows.push(["status", sync.status === "ready" ? "in sync" : sync.status]);
      }
      return { title: `${this.label} ${what}`, rows, note: "Streamed from DANDI and locked to the session clock using the camera's per-frame timestamps. Plays natively at 0.25–2×; outside that it steps frame by frame." };
    };
    stage.hoverable(this.panel, tip("video"));
  }

  anchor = () => this.panel.position.clone();
  busy = () => {
    const st = this.res.state.status;
    if (st === "loading" || st === "idle") return true;
    return this.res.sync?.status === "buffering";
  };

  private setStatus(s: string) {
    if (s === this.statusText) return;
    this.statusText = s;
    const sp = textSprite(s || " ", "#9fb3c8", 0.9);
    this.status.material.map?.dispose(); this.status.material.map = sp.material.map; this.status.material.needsUpdate = true;
    this.status.scale.copy(sp.scale);
  }

  update(f: FrameContext) {
    // yaw-only billboard toward the viewer
    const cam = f.stage.camera.position;
    this.panel.rotation.set(0, Math.atan2(cam.x - this.panel.position.x, cam.z - this.panel.position.z), 0);
    this.panel.updateMatrixWorld();
    const lens = this.camPos, pts = this.frustum.geometry.attributes.position as THREE.BufferAttribute;
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => new THREE.Vector3((sx * this.W) / 2, (sy * this.H) / 2, 0).applyMatrix4(this.panel.matrixWorld));
    corners.forEach((c, i) => { pts.setXYZ(2 * i, lens.x, lens.y, lens.z); pts.setXYZ(2 * i + 1, c.x, c.y, c.z); });
    pts.needsUpdate = true;

    const st = this.res.state.status;
    if (st === "absent") { this.setStatus("no video for this session"); return; }
    if (st === "error") { this.setStatus("video failed to load"); return; }
    const sync = this.res.sync; if (!sync) { this.setStatus("loading video…"); return; }
    if (!this.tex) {
      this.tex = new THREE.VideoTexture(sync.video); this.tex.colorSpace = THREE.SRGBColorSpace;
      this.panelMat.map = this.tex; this.panelMat.color.set("#ffffff"); this.panelMat.needsUpdate = true;
    }
    sync.update(f.t, f.rate, f.playing);
    this.setStatus(sync.status === "out-of-range" ? "camera not recording" : sync.status === "buffering" && sync.video.readyState < 2 ? "buffering…" : "");
  }
}
