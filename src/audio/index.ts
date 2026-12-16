// @figlets/lib1/audio: sonification synced to the clock. Sound is off until the person turns it on.
//   AudioBus           context, master, named mixer channels (remembered), listener on the camera
//   SpatialSource      a positioned source with tone / noise / click one-shots
//   ToneVoice, NoiseVoice  continuous voices you modulate every frame
//   GrainSynth         thousands of short grains per second (spikes) in an AudioWorklet
//   shown, ViewTest    "only what you can see makes a sound"
//   <SoundButton bus>  the on/off button + mixer (put it in <Transport>)
export { AudioBus, SpatialSource, ToneVoice, NoiseVoice, type AudioChannel } from "./audio";
export * from "./grains";
export { shown, ViewTest } from "./visibility";
export { SoundButton, Mixer } from "./react";
