// @figlets/lib1/apparatus: procedural apparatus for behaving animals, driven by the app (centimetres).
//   <HeadFixedRig driver hide>   mouse on a wheel; screen (Gabor), spout, speaker, cameras
//   <LinearTrack driver>          track with reward wells, sleep box and the animal
//   RigLayer / TrackLayer         the same as imperative layers (mount with <StageLayer>)
//   buildRodent                   the shared mouse/rat model
// A driver says, for each moment, where things are and which events happened; every method is
// optional, so a missing one leaves that part still.
export { RigLayer, POS, SCREEN, NO_STIM, type RigDriver, type RigEffects, type RigPart, type StimState } from "./rig";
export { TrackLayer, TRACK, type TrackDriver, type TrackEffects, type TrackPart, type Whereabouts } from "./track";
export { buildRodent, RODENT, type Rodent } from "./rodent";
export { HeadFixedRig, LinearTrack } from "./react";
