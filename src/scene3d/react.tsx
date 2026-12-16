// React bindings for the 3D stage. <Scene3D> is an r3f <Canvas> whose render loop steps the shared
// clock, so the 3D scene, the timeline and the plots all move together. Inside it, write ordinary
// r3f JSX, mount imperative layers with <StageLayer>, and give objects info with useHoverInfo.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type CSSProperties, type RefObject } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { useClock, useTicker, type Ticker } from "../core/index";
import type { AudioBus } from "../audio/index";
import type { TipContent } from "../layout/index";
import { Stage, type CameraView, type HoverInfo, type HoverOptions, type Layer } from "./stage";
import "./scene3d.css";

const StageContext = createContext<Stage | null>(null);
/** The stage (inside <Scene3D>). */
export function useStage(): Stage {
  const s = useContext(StageContext);
  if (!s) throw new Error("figlets: useStage must be used inside <Scene3D>");
  return s;
}

export type Scene3DProps = {
  /** the audio bus the scene's sounds use (its listener follows the camera); default: a private one */
  audio?: AudioBus;
  /** camera views: the first is where the camera starts; keys 1–9 fly to them */
  views?: CameraView[];
  /** background colour (default: transparent, showing the page) */
  background?: string;
  /** camera field of view / clip planes (scene units) */
  fov?: number; near?: number; far?: number;
  /** add soft default lights (hemisphere + key + fill); apparatus layers bring their own */
  lights?: boolean;
  /** called once the stage exists (e.g. to keep it for <ViewButtons> or flyTo) */
  onStage?: (s: Stage | null) => void;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
};

/** A 3D scene driven by the shared clock. Fill its parent. */
export function Scene3D({ audio, views, background, fov = 40, near = 0.05, far = 2000, lights = false, onStage, className, style, children }: Scene3DProps) {
  const v0 = views?.[0];
  return (
    <div className={`fg-scene3d ${className ?? ""}`} style={style}>
      <Canvas dpr={[1, 2]} gl={{ antialias: true }} camera={{ fov, near, far, position: v0 ? v0.pos.toArray() : [10, 8, 10] }}>
        {background && <color attach="background" args={[background]} />}
        {lights && <DefaultLights />}
        <StageRoot audio={audio} views={views} onStage={onStage}>{children}</StageRoot>
      </Canvas>
    </div>
  );
}

function DefaultLights() {
  return (
    <>
      <hemisphereLight args={["#cfe0ff", "#20242c", 1.1]} />
      <directionalLight position={[20, 30, 15]} intensity={1.6} />
      <directionalLight position={[-15, 10, -20]} intensity={0.5} />
    </>
  );
}

/** Only one scene steps the ticker per frame, even with several <Scene3D> on a page. */
const drivers = new WeakMap<Ticker, object[]>();

function StageRoot({ audio, views, onStage, children }: { audio?: AudioBus; views?: CameraView[]; onStage?: (s: Stage | null) => void; children?: ReactNode }) {
  const { gl, scene, camera } = useThree();
  const ticker = useTicker(), clock = useClock();
  const [stage, setStage] = useState<Stage | null>(null);
  const onStageRef = useRef(onStage); onStageRef.current = onStage;
  const viewsRef = useRef(views); viewsRef.current = views;

  useEffect(() => {
    const s = new Stage(gl, scene, camera as THREE.PerspectiveCamera, audio, clock);
    const v0 = viewsRef.current?.[0];
    if (v0) s.setView(v0.pos, v0.target);
    setStage(s); onStageRef.current?.(s);
    return () => { s.dispose(); setStage(null); onStageRef.current?.(null); };
  }, [gl, scene, camera, audio, clock]);

  // the stage runs inside the shared clock's frame; r3f's loop steps the ticker
  const me = useRef({});
  useEffect(() => {
    if (!stage) return;
    const list = drivers.get(ticker) ?? []; drivers.set(ticker, list); list.push(me.current);
    ticker.setExternal(true);
    const unsub = ticker.subscribe((f) => stage.frame(f, performance.now()), 10);
    const offSeek = clock.onSeek(() => stage.seeked(clock.t));
    return () => {
      unsub(); offSeek();
      const l = drivers.get(ticker)!; l.splice(l.indexOf(me.current), 1);
      if (!l.length) ticker.setExternal(false);
    };
  }, [stage, ticker, clock]);
  useFrame(() => { if (stage && drivers.get(ticker)?.[0] === me.current) ticker.step(performance.now()); });

  // keys 1–9: camera views
  useEffect(() => {
    if (!stage) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input,select,textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
      const v = viewsRef.current?.[Number(e.key) - 1];
      if (v && /^[1-9]$/.test(e.key)) stage.flyTo(v.pos, v.target);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stage]);

  return stage ? <StageContext.Provider value={stage}>{children}</StageContext.Provider> : null;
}

/** Mount an imperative Layer (procedural apparatus, brain, probes, video) on the stage. */
export function StageLayer({ layer }: { layer: Layer }) {
  const stage = useStage();
  useEffect(() => { stage.add(layer); return () => stage.remove(layer); }, [stage, layer]);
  return null;
}

/**
 * Give a JSX object an info tooltip (hover outlines it, click pins it; `fn` runs every frame
 * while pinned, so it can show the value at the current time).
 */
export function useHoverInfo(ref: RefObject<THREE.Object3D | null>, fn: (h: HoverInfo) => TipContent | null, opts?: HoverOptions) {
  const stage = useStage(), fnRef = useRef(fn); fnRef.current = fn;
  const { highlight, priority, marker } = opts ?? {};
  useEffect(() => {
    const obj = ref.current; if (!obj) return;
    return stage.hoverable(obj, (h) => fnRef.current(h), { highlight, priority, marker });
  }, [stage, ref, highlight, priority, marker]);
}

/** Buttons that fly the camera to each view (place them in an overlay, outside the canvas). */
export function ViewButtons({ stage, views }: { stage: Stage | null; views: CameraView[] }) {
  return (
    <div className="fg-views">
      {views.map((v, i) => (
        <button key={i} disabled={!stage} title={`${v.label} (key ${i + 1})`} onClick={() => stage?.flyTo(v.pos, v.target)}>
          <b>{i + 1}</b> {v.label}
        </button>
      ))}
    </div>
  );
}

/** Shorthand for a CameraView. */
export const view = (pos: [number, number, number], target: [number, number, number], label: string): CameraView =>
  ({ pos: new THREE.Vector3(...pos), target: new THREE.Vector3(...target), label });
