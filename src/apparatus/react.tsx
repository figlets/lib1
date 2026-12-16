// React wrappers: the apparatus as r3f components inside <Scene3D>. The driver is read through a
// ref, so it may be a fresh object each render; `hide` and the build options are fixed at mount.
import { useEffect, useMemo, useRef } from "react";
import { StageLayer } from "../scene3d/index";
import { RigLayer, type RigDriver, type RigPart } from "./rig";
import { TrackLayer, type TrackDriver } from "./track";

/** A proxy that always forwards to the latest driver (so a layer is built once). */
function useLiveDriver<D extends object>(d: D): D {
  const ref = useRef(d); ref.current = d;
  return useMemo(() => new Proxy({} as D, { get: (_t, k) => (ref.current as any)[k], has: (_t, k) => k in ref.current }), []);
}

/**
 * A head-fixed mouse on a wheel with a screen, spout, speaker and two cameras (centimetres; the
 * mouse faces −z). `hide` the parts this setup doesn't have. `onLayer` gives you the RigLayer
 * (e.g. to call rig.fx.cue() or set rig.actionsFor).
 */
export function HeadFixedRig({ driver = {}, hide, onLayer }: { driver?: RigDriver; hide?: RigPart[]; onLayer?: (rig: RigLayer | null) => void }) {
  const d = useLiveDriver(driver);
  const key = (hide ?? []).join(",");
  const layer = useMemo(() => new RigLayer(d, { hide }), [d, key]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onLayer?.(layer); return () => onLayer?.(null); }, [layer]);   // eslint-disable-line react-hooks/exhaustive-deps
  return <StageLayer layer={layer} />;
}

/** A linear track with reward wells at both ends, a sleep box beside it, and the animal (centimetres). */
export function LinearTrack({ driver = {}, fur, scale, onLayer }: { driver?: TrackDriver; fur?: string; scale?: number; onLayer?: (t: TrackLayer | null) => void }) {
  const d = useLiveDriver(driver);
  const layer = useMemo(() => new TrackLayer(d, { fur, scale }), [d, fur, scale]);
  useEffect(() => { onLayer?.(layer); return () => onLayer?.(null); }, [layer]);   // eslint-disable-line react-hooks/exhaustive-deps
  return <StageLayer layer={layer} />;
}
