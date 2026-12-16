// The upload key, in React: a hook for the stored key and whose it is, and a small link + dialog
// ("Add an upload key to share computed data"). The key is checked with the service before it is
// saved and is kept only in this browser. Styled by @figlets/lib1/layout's theme (fg-* classes).
import { useEffect, useRef, useState } from "react";
import { cache, getStoredUploadKey, setStoredUploadKey, type KeyInfo } from "./cache";

const listeners = new Set<() => void>();
const changed = () => { for (const f of listeners) f(); };

/** The stored key, the person it belongs to (null if not accepted, undefined while checking), and a setter. */
export function useUploadKey() {
  const [key, setKey] = useState(() => getStoredUploadKey());
  const [who, setWho] = useState<KeyInfo | null | undefined>(undefined);
  useEffect(() => { const f = () => setKey(getStoredUploadKey()); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  useEffect(() => {
    if (!key) { setWho(null); return; }
    let live = true; setWho(undefined);
    cache.whoami(key).then((w) => live && setWho(w), () => live && setWho(null));
    return () => { live = false; };
  }, [key]);
  /** check a key with the service and store it (null forgets it); resolves false if it isn't accepted */
  const save = async (k: string | null) => {
    if (!k) { setStoredUploadKey(null); changed(); return true; }
    const w = await cache.whoami(k).catch(() => null);
    if (!w) return false;
    setStoredUploadKey(k); changed(); return true;
  };
  return { key, who, save };
}

/** "Add an upload key…" / "Sharing as NAME · change", with its dialog. `onSaved` retries what was missing. */
export function UploadKeyLink({ onSaved }: { onSaved?: () => void }) {
  const { key, who, save } = useUploadKey();
  const dlg = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(""); const [msg, setMsg] = useState("");
  const open = (e: React.MouseEvent) => { e.preventDefault(); setDraft(key ?? ""); setMsg(""); dlg.current?.showModal(); };
  const submit = async () => {
    setMsg("Checking…");
    if (await save(draft.trim() || null)) { dlg.current?.close(); if (draft.trim()) onSaved?.(); }
    else setMsg("That key wasn't accepted (unknown, revoked or expired).");
  };
  return (
    <>
      {!key ? <a href="#" onClick={open} title="Data that has to be precomputed (like spikes sorted by time) comes from a shared cache. If a dataset isn't cached yet, someone with an upload key computes it once in their browser and shares it.">Add an upload key to share computed data</a>
        : who === undefined ? <span className="fg-dim">Checking upload key…</span>
        : who ? <span>Sharing computed data as <b>{who.name}</b> · <a href="#" onClick={open}>change</a></span>
        : <span>Upload key not accepted · <a href="#" onClick={open}>change</a></span>}
      <dialog ref={dlg} className="fg-dialog">
        <div className="fg-dialog-body">
          <div className="fg-title">Upload key for the shared cache</div>
          <p className="fg-dim">Some data has to be precomputed before it can be shown (for example, spike times re-sorted by time). Results live in a shared cache at derived-data.neurosift.app that anyone can read. When a dataset isn't cached yet, a browser with an upload key computes it once and shares it. The key is stored only in this browser.</p>
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="dck_…" autoComplete="off" spellCheck={false} />
          <div className="fg-dim">{msg}</div>
          <div className="fg-row">
            <button onClick={async () => { await save(null); dlg.current?.close(); }}>Forget key</button>
            <span style={{ flex: 1 }} />
            <button onClick={() => dlg.current?.close()}>Cancel</button>
            <button onClick={submit}>Save</button>
          </div>
        </div>
      </dialog>
    </>
  );
}
