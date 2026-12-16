// @figlets/lib1/scene3d: 3D scenes with react-three-fiber, driven by the shared clock.
//   <Scene3D views audio>        an r3f Canvas that steps the clock; our pan/orbit/zoom-to-pointer controls
//   useStage / StageLayer         the stage's services; mount imperative three.js layers
//   useHoverInfo / hoverable      info tooltips with "?" markers, live with the clock when pinned
//   ViewButtons / view            camera presets (keys 1–9)
//   VideoLayer / VideoSync        a video screen locked to per-frame timestamps
//   textSprite                    a camera-facing text label
export { Stage, type StageFrame, type HoverInfo, type HoverOptions, type Layer, type CameraView } from "./stage";
export { Scene3D, useStage, StageLayer, useHoverInfo, ViewButtons, view, type Scene3DProps } from "./react";
export { NavControls } from "./nav";
export { VideoSync } from "./video";
export { VideoLayer } from "./video-layer";
export { textSprite } from "./three-util";
