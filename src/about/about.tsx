// "About this experiment": a modal panel of sections (the app's own first: what the experiment is,
// what the view shows and plays, notes about the data; then Encore Science and the metadata).
// <AboutButton about={…}/> opens it (key A too). `about` may be a promise or null while it's built.
import { useEffect, useRef, useState } from "react";
import type { About } from "./types";
import "./about.css";

export function AboutPanel({ about, open, onClose }: { about: About | null; open: boolean; onClose: () => void }) {
  const d = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = d.current; if (!el) return;
    if (open && !el.open) el.showModal(); else if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog ref={d} className="fg-about" onClose={onClose} onClick={(e) => { if (e.target === d.current) onClose(); }}>
      <div className="hd">
        <span className="ttl">{about?.title ?? "About"}{about?.subtitle && <span className="sub">{about.subtitle}</span>}</span>
        <button title="Close" onClick={onClose}>✕</button>
      </div>
      <div className="bd">
        {!about ? <p className="fg-dim">Loading…</p> : about.sections.map((sec, k) => (
          <section key={k} className={sec.small ? "small" : ""}>
            <h3>{sec.heading}</h3>
            {sec.text?.map((t, i) => <p key={i}>{t}</p>)}
            {sec.rows?.length ? <table><tbody>{sec.rows.map(([a, b], i) => <tr key={i}><td>{a}</td><td>{b}</td></tr>)}</tbody></table> : null}
            {sec.links?.length ? <ul>{sec.links.map((l, i) => <li key={i}><a href={l.href} target="_blank" rel="noopener">{l.label}</a>{l.note && <span className="fg-dim"> {l.note}</span>}</li>)}</ul> : null}
            {sec.tags?.length ? <div className="tags">{sec.tags.map((t, i) => <span key={i}>{t}</span>)}</div> : null}
            {sec.items?.length ? <div className="items">{sec.items.map((it, i) => {
              const head = <>{it.mark && <span className="mark" style={it.markColor ? { color: it.markColor } : undefined}>{it.mark}</span>}<span>{it.text}</span></>;
              return it.detail ? <details key={i}><summary>{head}</summary><p>{it.detail}</p></details> : <div key={i} className="it">{head}</div>;
            })}</div> : null}
            {sec.more && <p><a href={sec.more.href} target="_blank" rel="noopener">{sec.more.label}</a></p>}
          </section>
        ))}
      </div>
    </dialog>
  );
}

/** A button (and key A) that opens the About panel. */
export function AboutButton({ about, label = "About this experiment", keys = true }: { about: About | null | Promise<About>; label?: string; keys?: boolean }) {
  const [open, setOpen] = useState(false);
  const a = useAwaited(about);
  useEffect(() => {
    if (!keys) return;
    const f = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input,select,textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "a" || e.key === "A") setOpen(true);
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [keys]);
  return (
    <>
      <a href="#" className="fg-about-link" title="What this experiment is, what you see and hear, and notes about the data (A)" onClick={(e) => { e.preventDefault(); setOpen(true); }}>{label}</a>
      <AboutPanel about={a} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function useAwaited<T>(v: T | null | Promise<T>): T | null {
  const [x, setX] = useState<T | null>(v instanceof Promise ? null : v);
  useEffect(() => {
    if (!(v instanceof Promise)) { setX(v); return; }
    let live = true; v.then((r) => { if (live) setX(r); }, () => {});
    return () => { live = false; };
  }, [v]);
  return x;
}
