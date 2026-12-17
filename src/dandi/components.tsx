// Building blocks for dandiset dashboards: the panel grid, stat tiles, bar lists, an asset table,
// the dandiset's description and contributors, and NWB file views. Dark theme (figlets' --fg-* colours).
import { Component, createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Panel } from "../layout/index";
import type { RemoteH5 } from "../nwb/index";
import { fmtBytes, neurosiftUrl, parsePath, roleLabel, type Asset, type Contributor, type DandisetMeta } from "./api";
import { assetHref, prefetchAsset, useAsync, useDandisetRef, useNwb } from "./hooks";
import "./dandi.css";

// ---- the grid ----

/** One panel of a dashboard page. */
export type PanelSpec = {
  id: string;
  title: string;
  /** Columns out of 12 (default 6). Use 12 for full width, 4 for a third, 3 for a quarter. */
  span?: number;
  /** Fixed height in px; default: as tall as its content. */
  height?: number;
  /** Rows to span in a dense grid (rarely needed). */
  rows?: number;
  /** Small buttons or links in the panel's title bar. */
  actions?: ReactNode;
  /** No padding inside (for tables and plots that fill the panel). */
  flush?: boolean;
  /** Render at once even when off screen (default: panels mount when scrolled near). */
  eager?: boolean;
  render: () => ReactNode;
};

/**
 * Lays panels out on a 12-column grid (one column on narrow screens). Each panel has its own error
 * boundary. Panels mount when they come within 300 px of the viewport (`lazy`, default), so a long page
 * loads only what is on screen first.
 *
 * Timing: each cell's `data-state` goes "deferred" → "loading" → "ready" (once every `Loaded` inside it has
 * its data or an error), with performance marks "fg:panel-start:<id>" and "fg:panel-ready:<id>", which
 * page-speed tools read.
 */
export function DashboardGrid({ panels, lazy = true }: { panels: PanelSpec[]; lazy?: boolean }) {
  return (
    <div className="dd-grid">
      {panels.map((p) => (
        <GridCell key={p.id} p={p} lazy={lazy && !p.eager} />
      ))}
    </div>
  );
}

type Tracker = { begin: () => void; end: () => void };
const PanelTracker = createContext<Tracker | null>(null);

function GridCell({ p, lazy }: { p: PanelSpec; lazy: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!lazy || typeof IntersectionObserver === "undefined");
  const pending = useRef(0);
  const done = useRef(false);
  const shown = useRef(false);
  const tracker = useMemo<Tracker>(() => {
    const check = () => {
      if (done.current || !shown.current || pending.current > 0) return;
      done.current = true;
      if (ref.current) ref.current.dataset.state = "ready";
      performance.mark(`fg:panel-ready:${p.id}`);
    };
    return {
      begin: () => {
        pending.current++;
      },
      end: () => {
        pending.current--;
        check();
      },
      check,
    } as Tracker & { check: () => void };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (visible) return;
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setVisible(true);
        io.disconnect();
      }
    }, { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  // Runs after the panel's own effects, so every Loaded inside has registered by now.
  useEffect(() => {
    if (!visible || shown.current) return;
    shown.current = true;
    if (ref.current) ref.current.dataset.state = "loading";
    performance.mark(`fg:panel-start:${p.id}`);
    (tracker as Tracker & { check: () => void }).check();
  }, [visible, tracker, p.id]);

  return (
    <div
      ref={ref}
      className="dd-cell"
      style={{
        gridColumn: `span ${Math.min(12, Math.max(1, p.span ?? 6))}`,
        gridRow: p.rows ? `span ${p.rows}` : undefined,
        height: p.height,
      }}
      data-panel={p.id}
      data-state={visible ? undefined : "deferred"}
    >
      <Panel title={p.title} actions={p.actions} flush={p.flush}>
        {visible ? (
          <PanelTracker.Provider value={tracker}>
            <PanelBoundary name={p.title}>
              <div className="dd-panel-body">{p.render()}</div>
            </PanelBoundary>
          </PanelTracker.Provider>
        ) : (
          <div className="dd-deferred" style={{ minHeight: p.height ? undefined : 120 }} />
        )}
      </Panel>
    </div>
  );
}

/** Keeps one broken panel from taking the page down; shows its error instead. */
export class PanelBoundary extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error(`Panel "${this.props.name}" failed:`, error);
  }
  render() {
    if (this.state.error)
      return (
        <div className="dd-error">
          This panel failed: {this.state.error.message}{" "}
          <button className="dd-link-btn" onClick={() => this.setState({ error: null })}>
            Retry
          </button>
        </div>
      );
    return this.props.children;
  }
}

// ---- loading / errors ----

/** Shows a spinner while loading, the error if any, otherwise renders children with the data. */
export function Loaded<T>({
  state,
  label = "Loading…",
  children,
}: {
  state: { data: T | undefined; error?: string; loading: boolean };
  label?: string;
  children: (data: T) => ReactNode;
}) {
  // Tell the enclosing panel (if any) it is waiting, until the data or an error arrives.
  const tracker = useContext(PanelTracker);
  const settled = state.data !== undefined || !!state.error;
  useEffect(() => {
    if (!tracker || settled) return;
    tracker.begin();
    return () => tracker.end();
  }, [tracker, settled]);
  if (state.error) return <div className="dd-error">{state.error}</div>;
  if (state.data === undefined) return <Spinner label={label} />;
  return <>{children(state.data)}</>;
}

export function Spinner({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="dd-loading">
      <span className="dd-spinner" />
      {label}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="dd-empty">{children}</div>;
}

// ---- numbers ----

export type Stat = { label: string; value: ReactNode; hint?: string };

/** A row of big numbers (files, size, subjects…). */
export function StatTiles({ stats }: { stats: Stat[] }) {
  return (
    <div className="dd-stats">
      {stats.map((s) => (
        <div key={s.label} className="dd-stat" title={s.hint}>
          <div className="dd-stat-value">{s.value}</div>
          <div className="dd-stat-label">{s.label}</div>
        </div>
      ))}
    </div>
  );
}

/** Stat tiles from the dandiset's assetsSummary. */
export function SummaryStats({ meta }: { meta: DandisetMeta }) {
  const s = meta.assetsSummary ?? {};
  const stats: Stat[] = [
    { label: "Files", value: (s.numberOfFiles ?? 0).toLocaleString() },
    { label: "Size", value: fmtBytes(s.numberOfBytes ?? 0) },
  ];
  if (s.numberOfSubjects) stats.push({ label: "Subjects", value: s.numberOfSubjects.toLocaleString() });
  if (s.numberOfSamples) stats.push({ label: "Samples", value: s.numberOfSamples.toLocaleString() });
  if (s.numberOfCells) stats.push({ label: "Cells", value: s.numberOfCells.toLocaleString() });
  return <StatTiles stats={stats} />;
}

export type BarItem = { label: string; value: number; color?: string; hint?: string; onClick?: () => void };

/** Horizontal bars with labels and values: counts per subject, sizes per file type… */
export function BarList({ items, format = (v) => v.toLocaleString(), max = 30 }: { items: BarItem[]; format?: (v: number) => string; max?: number }) {
  const shown = items.slice(0, max);
  const top = Math.max(1, ...shown.map((i) => i.value));
  return (
    <div className="dd-bars">
      {shown.map((it) => (
        <div
          key={it.label}
          className={"dd-bar-row" + (it.onClick ? " clickable" : "")}
          title={it.hint ?? `${it.label}: ${format(it.value)}`}
          onClick={it.onClick}
        >
          <span className="dd-bar-label">{it.label}</span>
          <span className="dd-bar-track">
            <span className="dd-bar-fill" style={{ width: `${(100 * it.value) / top}%`, background: it.color }} />
          </span>
          <span className="dd-bar-value">{format(it.value)}</span>
        </div>
      ))}
      {items.length > max && <div className="dd-dim">…and {items.length - max} more</div>}
    </div>
  );
}

/** Group items and count them (or sum a value), largest first. */
export function tally<T>(items: T[], key: (t: T) => string | undefined, value: (t: T) => number = () => 1): BarItem[] {
  const m = new Map<string, number>();
  for (const it of items) {
    const k = key(it);
    if (k === undefined) continue;
    m.set(k, (m.get(k) ?? 0) + value(it));
  }
  return [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
}

/** Small label/value table. */
export function KeyValue({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <table className="dd-kv">
      <tbody>
        {rows
          .filter(([, v]) => v !== undefined && v !== null && v !== "")
          .map(([k, v]) => (
            <tr key={k}>
              <th>{k}</th>
              <td>{v}</td>
            </tr>
          ))}
      </tbody>
    </table>
  );
}

export function Tags({ items }: { items: (string | undefined)[] }) {
  const shown = items.filter(Boolean) as string[];
  if (!shown.length) return null;
  return (
    <div className="dd-tags">
      {shown.map((t) => (
        <span key={t} className="dd-tag">
          {t}
        </span>
      ))}
    </div>
  );
}

// ---- the dandiset ----

/** Description (collapsible), keywords, license, DOI and citation. */
export function DandisetDescription({ meta, lines = 6 }: { meta: DandisetMeta; lines?: number }) {
  const [open, setOpen] = useState(false);
  const s = meta.assetsSummary ?? {};
  return (
    <div className="dd-about">
      {meta.description && (
        <>
          <p className={"dd-description" + (open ? " open" : "")} style={{ WebkitLineClamp: open ? undefined : lines }}>
            {meta.description}
          </p>
          {meta.description.length > 400 && (
            <button className="dd-link-btn" onClick={() => setOpen(!open)}>
              {open ? "Show less" : "Show more"}
            </button>
          )}
        </>
      )}
      <Tags
        items={[
          ...(s.species ?? []).map((x) => x.name),
          ...(s.approach ?? []).map((x) => x.name),
          ...(s.measurementTechnique ?? []).map((x) => x.name),
          ...(meta.keywords ?? []),
        ]}
      />
      <KeyValue
        rows={[
          ["License", (meta.license ?? []).map((l) => l.replace(/^spdx:/, "")).join(", ")],
          ["DOI", meta.doi ? <a href={`https://doi.org/${meta.doi}`} target="_blank" rel="noreferrer">{meta.doi}</a> : undefined],
          ["Created", meta.dateCreated ? new Date(meta.dateCreated).toLocaleDateString() : undefined],
          ["Published", meta.datePublished ? new Date(meta.datePublished).toLocaleDateString() : undefined],
        ]}
      />
      {meta.citation && <p className="dd-citation">{meta.citation}</p>}
    </div>
  );
}

/** People and organisations, with roles. */
export function Contributors({ contributors }: { contributors: Contributor[] }) {
  if (!contributors.length) return <Empty>No contributors listed.</Empty>;
  return (
    <ul className="dd-people">
      {contributors.map((c, i) => (
        <li key={i}>
          <span className="dd-person-name">
            {c.identifier && c.schemaKey === "Person" ? (
              <a href={`https://orcid.org/${c.identifier}`} target="_blank" rel="noreferrer">
                {c.name}
              </a>
            ) : (
              c.name
            )}
          </span>
          <span className="dd-dim">{(c.roleName ?? []).map(roleLabel).join(", ")}</span>
        </li>
      ))}
    </ul>
  );
}

/** Related papers, protocols, code… */
export function RelatedResources({ meta }: { meta: DandisetMeta }) {
  const items = (meta.relatedResource ?? []).filter((r) => r.url || r.identifier);
  if (!items.length) return <Empty>No related resources listed.</Empty>;
  return (
    <ul className="dd-links">
      {items.map((r, i) => {
        const href = r.url ?? (r.identifier?.startsWith("doi:") ? `https://doi.org/${r.identifier.slice(4)}` : r.identifier);
        return (
          <li key={i}>
            <span className="dd-dim">{roleLabel(String(r.relation ?? "related"))}</span>{" "}
            <a href={href} target="_blank" rel="noreferrer">
              {r.name || href}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

// ---- assets ----

export type AssetColumn = { id: string; label: string; value: (a: Asset) => string | number | undefined; align?: "right"; format?: (v: any) => string };

export const DEFAULT_ASSET_COLUMNS: AssetColumn[] = [
  { id: "subject", label: "Subject", value: (a) => parsePath(a.path).subject },
  { id: "session", label: "Session", value: (a) => parsePath(a.path).session },
  { id: "suffix", label: "Type", value: (a) => parsePath(a.path).suffix },
  { id: "size", label: "Size", value: (a) => a.size, align: "right", format: fmtBytes },
];

/**
 * A sortable, filterable table of assets. Clicking a row opens the file's page (#/asset/<id>);
 * pass `onPick` to do something else. Shows `limit` rows at a time.
 */
export function AssetTable({
  assets,
  columns = DEFAULT_ASSET_COLUMNS,
  onPick,
  limit = 200,
  showPath = true,
}: {
  assets: Asset[];
  columns?: AssetColumn[];
  onPick?: (a: Asset) => void;
  limit?: number;
  showPath?: boolean;
}) {
  const { dandisetId, version } = useDandisetRef();
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ id: string; dir: 1 | -1 }>({ id: "path", dir: 1 });
  const [shown, setShown] = useState(limit);
  // Hovering a row starts opening that file, so its page is quicker when clicked.
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const filtered = needle ? assets.filter((a) => a.path.toLowerCase().includes(needle)) : assets;
    const col = columns.find((c) => c.id === sort.id);
    const val = (a: Asset) => (col ? col.value(a) : a.path) ?? "";
    return [...filtered].sort((a, b) => {
      const x = val(a), y = val(b);
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * sort.dir;
    });
  }, [assets, q, sort, columns]);
  const head = (id: string, label: string, align?: "right") => (
    <th
      key={id}
      className={align === "right" ? "num" : undefined}
      onClick={() => setSort((s) => ({ id, dir: s.id === id ? ((-s.dir) as 1 | -1) : 1 }))}
    >
      {label}
      {sort.id === id ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
    </th>
  );
  return (
    <div className="dd-table-wrap">
      <div className="dd-table-bar">
        <input className="dd-input" placeholder={`Filter ${assets.length.toLocaleString()} files…`} value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="dd-dim">{rows.length.toLocaleString()} shown</span>
      </div>
      <div className="dd-table-scroll">
        <table className="dd-table">
          <thead>
            <tr>
              {showPath && head("path", "Path")}
              {columns.map((c) => head(c.id, c.label, c.align))}
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, shown).map((a) => (
              <tr
                key={a.asset_id}
                className="clickable"
                onClick={() => (onPick ? onPick(a) : (location.hash = assetHref(a)))}
                onMouseEnter={() => {
                  clearTimeout(hoverTimer.current);
                  hoverTimer.current = setTimeout(() => prefetchAsset(a), 150);
                }}
                onMouseLeave={() => clearTimeout(hoverTimer.current)}
              >
                {showPath && <td className="dd-path">{a.path}</td>}
                {columns.map((c) => {
                  const v = c.value(a);
                  return (
                    <td key={c.id} className={c.align === "right" ? "num" : undefined}>
                      {v === undefined ? "" : c.format ? c.format(v) : String(v)}
                    </td>
                  );
                })}
                <td className="num">
                  {a.path.endsWith(".nwb") && (
                    <a
                      href={neurosiftUrl(dandisetId, version, a.asset_id)}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      title="Open in Neurosift"
                    >
                      Neurosift ↗
                    </a>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > shown && (
        <button className="dd-link-btn" onClick={() => setShown(shown + limit)}>
          Show {Math.min(limit, rows.length - shown)} more
        </button>
      )}
    </div>
  );
}

// ---- NWB ----

export type NwbNode = { path: string; kind: "group" | "dataset" | string; type?: string; shape?: number[]; dtype?: string; description?: string };

/** The children of a group, with neurodata types, shapes and descriptions. */
export async function nwbChildren(h5: RemoteH5, path: string): Promise<NwbNode[]> {
  const keys = await h5.keys(path);
  return Promise.all(
    keys.map(async (k) => {
      const p = path === "/" ? `/${k}` : `${path}/${k}`;
      const info = await h5.info(p).catch(() => null);
      const attrs = (info?.attrs ?? {}) as Record<string, unknown>;
      return {
        path: p,
        kind: info?.kind ?? "group",
        type: typeof attrs.neurodata_type === "string" ? attrs.neurodata_type : undefined,
        shape: info?.shape,
        dtype: info?.dtype,
        description: typeof attrs.description === "string" ? attrs.description : undefined,
      };
    }),
  );
}

/** An expandable tree of an NWB file's groups and datasets. */
export function NwbTree({ assetId, root = "/" }: { assetId: string; root?: string }) {
  const h5 = useNwb(assetId);
  return <Loaded state={h5} label="Opening the file…">{(f) => <NwbTreeLevel h5={f} path={root} depth={0} />}</Loaded>;
}

function NwbTreeLevel({ h5, path, depth }: { h5: RemoteH5; path: string; depth: number }) {
  const kids = useAsync(() => nwbChildren(h5, path), [h5, path]);
  return (
    <Loaded state={kids} label="Reading…">
      {(nodes) => (
        <ul className="dd-tree" style={{ paddingLeft: depth ? 14 : 0 }}>
          {nodes.map((n) => (
            <NwbTreeNode key={n.path} h5={h5} node={n} depth={depth} />
          ))}
        </ul>
      )}
    </Loaded>
  );
}

function NwbTreeNode({ h5, node, depth }: { h5: RemoteH5; node: NwbNode; depth: number }) {
  const [open, setOpen] = useState(false);
  const name = node.path.split("/").pop();
  const isGroup = node.kind === "group";
  return (
    <li>
      <div className={"dd-tree-row" + (isGroup ? " clickable" : "")} onClick={() => isGroup && setOpen(!open)} title={node.description}>
        <span className="dd-tree-caret">{isGroup ? (open ? "▾" : "▸") : "·"}</span>
        <span className="dd-tree-name">{name}</span>
        {node.type && <span className="dd-tag small">{node.type}</span>}
        {node.shape && <span className="dd-dim">[{node.shape.join(" × ")}] {node.dtype}</span>}
      </div>
      {open && <NwbTreeLevel h5={h5} path={node.path} depth={depth + 1} />}
    </li>
  );
}

function fmtAttr(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "bigint" || typeof v === "boolean") return String(v);
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    const a = Array.from(v as ArrayLike<unknown>);
    return a.slice(0, 12).map(fmtAttr).join(", ") + (a.length > 12 ? `, … (${a.length})` : "");
  }
  return JSON.stringify(v);
}

/**
 * One object of an NWB file (a group such as a table or a TimeSeries, or a dataset): its neurodata type,
 * description and other attributes, then its contents (groups) or its shape and first values (datasets).
 */
export function NwbObjectInfo({ assetId, path, preview = 20 }: { assetId: string; path: string; preview?: number }) {
  const h5 = useNwb(assetId);
  const obj = useAsync(async () => {
    const f = h5.data;
    if (!f) return undefined;
    const info = await f.info(path);
    if (!info) throw new Error(`${path} is not in this file.`);
    const children = info.kind === "group" ? await nwbChildren(f, path) : [];
    let values: unknown;
    if (info.kind === "dataset") {
      const n = info.shape?.[0];
      values = (await f.read(path, n ? { slice: [0, Math.min(n, preview)] } : {})).value;
    }
    return { info, children, values };
  }, [h5.data, path, preview]);
  if (h5.error) return <div className="dd-error">{h5.error}</div>;
  return (
    <Loaded state={obj} label="Reading the object…">
      {(o) => {
        if (!o) return null;
        const attrs = (o.info.attrs ?? {}) as Record<string, unknown>;
        const skip = new Set(["neurodata_type", "namespace", "object_id", "description", "colnames"]);
        const rest = Object.entries(attrs).filter(([k]) => !skip.has(k));
        const cols = attrs.colnames ? fmtAttr(attrs.colnames) : "";
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <KeyValue
              rows={[
                ["Type", [attrs.neurodata_type, attrs.namespace && `(${attrs.namespace})`].filter(Boolean).join(" ") || o.info.kind],
                ["Description", typeof attrs.description === "string" && attrs.description !== "no description" ? attrs.description : undefined],
                ["Shape", o.info.kind === "dataset" ? `${(o.info.shape ?? []).join(" × ") || "scalar"} ${o.info.dtype ?? ""}` : undefined],
                ["Columns", cols || undefined],
                ...rest.map(([k, v]) => [k, fmtAttr(v)] as [string, string]),
              ]}
            />
            {o.children.length > 0 && (
              <div className="dd-table-scroll">
                <table className="dd-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Type</th>
                      <th>Shape</th>
                      <th>Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    {o.children.map((c) => (
                      <tr key={c.path}>
                        <td className="dd-path">{c.path.split("/").pop()}</td>
                        <td>{c.type ?? (c.kind === "group" ? "group" : "")}</td>
                        <td>{c.shape ? `${c.shape.join(" × ")} ${c.dtype ?? ""}` : ""}</td>
                        <td style={{ whiteSpace: "normal" }}>{c.description && c.description !== "no description" ? c.description : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {o.values !== undefined && (
              <div>
                <div className="dd-dim" style={{ marginBottom: 4 }}>
                  {o.info.shape?.length ? `First ${Math.min(o.info.shape[0], preview)} of ${o.info.shape[0]}` : "Value"}
                </div>
                <pre className="dd-pre">{fmtAttr(o.values)}</pre>
              </div>
            )}
          </div>
        );
      }}
    </Loaded>
  );
}

/** Session and subject metadata read from an NWB file. */
export function NwbSessionInfo({ assetId }: { assetId: string }) {
  const h5 = useNwb(assetId);
  const info = useAsync(async () => {
    const f = h5.data;
    if (!f) return undefined;
    const s = (p: string) => f.tryRead<unknown>(p).then((v) => (v === undefined ? undefined : Array.isArray(v) ? v.join(", ") : String(v)));
    const [desc, id, start, subj, species, sex, age, genotype, lab, inst, exp] = await Promise.all([
      s("/session_description"),
      s("/identifier"),
      s("/session_start_time"),
      s("/general/subject/subject_id"),
      s("/general/subject/species"),
      s("/general/subject/sex"),
      s("/general/subject/age"),
      s("/general/subject/genotype"),
      s("/general/lab"),
      s("/general/institution"),
      s("/general/experimenter"),
    ]);
    return { desc, id, start, subj, species, sex, age, genotype, lab, inst, exp };
  }, [h5.data]);
  if (h5.error) return <div className="dd-error">{h5.error}</div>;
  return (
    <Loaded state={info} label="Reading session metadata…">
      {(i) =>
        i && (
          <KeyValue
            rows={[
              ["Session", i.desc],
              ["Identifier", i.id],
              ["Start", i.start ? new Date(i.start).toLocaleString() : undefined],
              ["Subject", i.subj],
              ["Species", i.species],
              ["Sex", i.sex],
              ["Age", i.age],
              ["Genotype", i.genotype],
              ["Lab", [i.lab, i.inst].filter(Boolean).join(", ")],
              ["Experimenter", i.exp],
            ]}
          />
        )
      }
    </Loaded>
  );
}
