// One shared tooltip. Producers (the 3D scene, the timeline, info buttons, DOM controls) show it
// under their own owner key so they don't fight. Info opens on a click and stays pinned (it keeps
// updating until you click elsewhere or press Escape), so it never covers what you point at.

export type TipAction = { label: string; run: () => void };
export type TipContent = { title: string; rows?: [string, string][]; note?: string; color?: string; actions?: TipAction[] } | string;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

class TooltipImpl {
  private el: HTMLDivElement | null = null;
  private owner: string | null = null;
  private last = "";
  private pinned = false;
  private onClose: (() => void) | null = null;
  private actions: TipAction[] = [];

  private ensure() {
    if (this.el) return this.el;
    const el = document.createElement("div");
    el.className = "fg-tip";
    // body re-renders whenever the (live) content changes; actions only when their labels change,
    // so a button is never replaced under a click
    el.innerHTML = `<div class="body"></div><div class="acts"></div>`;
    document.body.appendChild(el);
    this.el = el;
    // a pinned tip closes on any press outside it, or Escape
    window.addEventListener("pointerdown", (e) => { if (this.pinned && !el.contains(e.target as Node)) this.close(); }, true);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape" && this.pinned) this.close(); });
    el.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      if (t.classList.contains("x")) this.close();
      const i = t.closest<HTMLElement>("[data-act]")?.dataset.act;
      if (i !== undefined) { const a = this.actions[Number(i)]; this.close(); a?.run(); }
    });
    return el;
  }

  private render(content: TipContent) {
    return (this.pinned ? `<span class="x" title="">×</span>` : "") + renderTip(content);
  }
  private lastActs = "";

  /**
   * Show `content` near the client point (x, y). Rows are [key, value]; values may contain simple
   * HTML. With `pin`, the tip stays (and accepts clicks on its ×) until closed; `onClose` is called then.
   */
  show(owner: string, x: number, y: number, content: TipContent, pin?: { onClose?: () => void }) {
    const el = this.ensure();
    if (this.pinned && this.owner !== owner) return;          // a pinned tip wins
    if (pin && !(this.pinned && this.owner === owner)) { this.pinned = true; this.onClose = pin.onClose ?? null; }
    this.actions = typeof content === "string" ? [] : content.actions ?? [];
    const html = this.render(content);
    if (html !== this.last) { el.querySelector(".body")!.innerHTML = html; this.last = html; }
    const acts = this.pinned ? this.actions.map((a, i) => `<button data-act="${i}">${esc(a.label)}</button>`).join("") : "";
    if (acts !== this.lastActs) { el.querySelector(".acts")!.innerHTML = acts; this.lastActs = acts; }
    this.owner = owner;
    el.classList.add("show");
    el.classList.toggle("pinned", this.pinned);
    const pad = 12, w = el.offsetWidth, h = el.offsetHeight;
    let left = x + pad, top = y + pad;
    if (left + w > innerWidth - 4) left = x - w - pad;
    if (top + h > innerHeight - 4) top = y - h - pad;
    el.style.transform = `translate(${Math.max(4, left)}px, ${Math.max(4, top)}px)`;
  }
  hide(owner: string) {
    if (this.owner !== owner || !this.el || this.pinned) return;
    this.el.classList.remove("show");
    this.owner = null;
  }
  /** Close the pinned tip (if any). */
  close() {
    if (!this.el) return;
    const cb = this.onClose;
    this.pinned = false; this.onClose = null; this.owner = null; this.last = ""; this.lastActs = "";
    this.el.querySelector(".acts")!.innerHTML = "";
    this.el.classList.remove("show", "pinned");
    cb?.();
  }
  get isPinned() { return this.pinned; }
  get currentOwner() { return this.owner; }
}

/** HTML for tooltip content (title, key/value rows, note), shared with panels that show info. */
export function renderTip(content: TipContent): string {
  return typeof content === "string" ? `<div class="t">${esc(content)}</div>` :
    `<div class="t"${content.color ? ` style="color:${content.color}"` : ""}>${esc(content.title)}</div>` +
    (content.rows?.length ? `<table>${content.rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`).join("")}</table>` : "") +
    (content.note ? `<div class="n">${esc(content.note)}</div>` : "");
}

export const tooltip = new TooltipImpl();

/**
 * Styled hover tooltips for DOM controls: any element with `title` or `data-tip` under `root` gets
 * the shared tooltip instead of the browser's native one.
 */
export function bindDomTips(root: HTMLElement = document.body) {
  let cur: HTMLElement | null = null;
  root.addEventListener("pointerover", (e) => {
    const el = (e.target as HTMLElement)?.closest?.("[title],[data-tip]") as HTMLElement | null;
    if (!el || el.closest(".fg-tip")) return;
    if (el.hasAttribute("title")) { el.dataset.tip = el.getAttribute("title")!; el.removeAttribute("title"); }
    cur = el;
  });
  root.addEventListener("pointermove", (e) => {
    if (!cur) return;
    if (!cur.isConnected || !cur.contains(e.target as Node)) { cur = null; tooltip.hide("dom"); return; }
    const tip = cur.dataset.tip; if (!tip) return;
    tooltip.show("dom", e.clientX, e.clientY, tip);
  });
  root.addEventListener("pointerout", (e) => {
    if (cur && !cur.contains(e.relatedTarget as Node)) { cur = null; tooltip.hide("dom"); }
  });
  root.addEventListener("pointerdown", () => tooltip.hide("dom"));
}
