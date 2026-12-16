// The sound control: a button that turns sound on (the click browsers require to start audio) or
// off, with a mixer that mutes or turns down each channel. Sound is never on by default.
// Put it in <Transport>'s children. Key M toggles.
import { useEffect, useReducer, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { AudioBus } from "./audio";

function useBusVersion(bus: AudioBus) {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => { const a = bus.onState(bump), b = bus.onChannels(bump); return () => { a(); b(); }; }, [bus]);
}

/** `channels`: the mixer channels to list (default: every channel in use). */
export function SoundButton({ bus, channels, keys = true }: { bus: AudioBus; channels?: string[]; keys?: boolean }) {
  useBusVersion(bus);
  const [open, setOpen] = useState<DOMRect | null>(null);
  const box = useRef<HTMLSpanElement>(null), pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) setOpen(null); };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);
  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input,select,textarea") || e.metaKey || e.ctrlKey) return;
      if (e.key === "m" || e.key === "M") bus.toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bus, keys]);
  const on = bus.on;
  return (
    <span className="snd" ref={box} style={{ position: "relative" }}>
      <button className={`sound ${on ? "on" : ""}`} title="Sound on/off (M)" onClick={() => bus.toggle()}>{on ? "🔊 sound on" : "🔈 sound off"}</button>
      <button className="mixbtn" title="Sound mixer: mute or turn down each kind of sound" onClick={(e) => setOpen(open ? null : e.currentTarget.parentElement!.getBoundingClientRect())}>▾</button>
      {/* in a portal, fixed above (or below) the button, so no panel clips it */}
      {open && createPortal(<div ref={pop}><Mixer bus={bus} channels={channels} style={open.top > 260
        ? { position: "fixed", left: open.left, bottom: innerHeight - open.top + 6 }
        : { position: "fixed", left: open.left, top: open.bottom + 6, bottom: "auto" }} /></div>, document.body)}
    </span>
  );
}

/** One row per channel (mute + volume), plus the master volume. */
export function Mixer({ bus, channels, style }: { bus: AudioBus; channels?: string[]; style?: CSSProperties }) {
  useBusVersion(bus);
  const chans = channels ? channels.map((id) => bus.channel(id)) : [...bus.channels.values()].filter((c) => c.id !== "main" || c.node);
  return (
    <div className="fg-mixer show" style={style}>
      <div className="mh">Sound mixer{bus.on ? "" : <span className="dim"> (sound is off)</span>}</div>
      <label className="mx master"><span>Master volume</span>
        <input type="range" min={0} max={1.5} step={0.05} value={bus.volume} onChange={(e) => bus.setVolume(Number(e.target.value))} /></label>
      {chans.map((c) => (
        <label className="mx" key={c.id}>
          <input type="checkbox" checked={!c.muted} onChange={(e) => bus.setChannel(c.id, { muted: !e.target.checked })} />
          <span>{c.label}</span>
          <input type="range" min={0} max={2} step={0.05} value={c.volume} disabled={c.muted} onChange={(e) => bus.setChannel(c.id, { volume: Number(e.target.value) })} />
        </label>
      ))}
      {!chans.length && <div className="dim">No sounds yet.</div>}
      <div className="mf">
        <a href="#" onClick={(e) => { e.preventDefault(); for (const c of chans) bus.setChannel(c.id, { muted: false }); }}>all on</a>{" · "}
        <a href="#" onClick={(e) => { e.preventDefault(); for (const c of chans) bus.setChannel(c.id, { muted: true }); }}>all off</a>
      </div>
    </div>
  );
}
