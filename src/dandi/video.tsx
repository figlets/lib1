// Video files on DANDI (behaviour cameras, usually MP4). Two things trip players up:
// - The page is cross-origin isolated (COEP), in the builder's preview at least: a <video> (or <img>,
//   <audio>) from another site, such as the archive's S3 bucket, is blocked unless it is requested in
//   CORS mode. The browser then reports "MEDIA_ERR_SRC_NOT_SUPPORTED" (error 4), which looks like a
//   format problem but isn't. Always set crossOrigin="anonymous" (the archive allows CORS).
// - Some cameras record HEVC (H.265) or other codecs the browser may not decode. mp4Info() reads the
//   codec from the file's header so the panel can say so instead of failing silently.
import { useEffect, useRef, useState } from "react";
import { resolveAssetUrl } from "./api";
import { useAsync } from "./hooks";
import { KeyValue } from "./components";

export type Mp4Info = {
  codec: string; // RFC 6381 codec string, e.g. "avc1.640028"
  codecName: string; // "H.264", "HEVC (H.265)"…
  width: number;
  height: number;
  frames?: number;
  duration?: number; // seconds
  fps?: number;
  /** "probably" / "maybe" / "" from the browser's canPlayType. */
  playable: string;
};

const CODEC_NAMES: Record<string, string> = {
  avc1: "H.264", avc3: "H.264", hvc1: "HEVC (H.265)", hev1: "HEVC (H.265)", av01: "AV1", vp09: "VP9", mp4v: "MPEG-4 Part 2",
};

async function range(url: string, start: number, end: number): Promise<DataView> {
  const r = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
  if (!r.ok) throw new Error(`HTTP ${r.status} reading the video header`);
  return new DataView(await r.arrayBuffer());
}

const fourcc = (v: DataView, o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
const hex2 = (n: number) => n.toString(16).padStart(2, "0");

/** Child boxes of the box whose payload spans [start, end) in v. */
function* boxes(v: DataView, start: number, end: number): Generator<{ type: string; start: number; end: number }> {
  let o = start;
  while (o + 8 <= end) {
    let size = v.getUint32(o);
    const type = fourcc(v, o + 4);
    let header = 8;
    if (size === 1) {
      size = Number(v.getBigUint64(o + 8));
      header = 16;
    } else if (size === 0) size = end - o;
    if (size < header) return;
    yield { type, start: o + header, end: Math.min(o + size, end) };
    o += size;
  }
}
const child = (v: DataView, b: { start: number; end: number }, type: string) => [...boxes(v, b.start, b.end)].find((c) => c.type === type);

/**
 * Codec, size, frame count and duration of an MP4's first video track, from its header (a few range
 * requests; the 'moov' box may be at the start or the end of the file). Needs the file size.
 */
export async function mp4Info(url: string, size: number): Promise<Mp4Info> {
  // Find 'moov' among the top-level boxes by reading just their headers.
  let o = 0;
  let moov: { start: number; size: number } | null = null;
  for (let i = 0; i < 64 && o < size; i++) {
    const h = await range(url, o, Math.min(o + 16, size));
    let boxSize = h.getUint32(0);
    const type = fourcc(h, 4);
    if (boxSize === 1) boxSize = Number(h.getBigUint64(8));
    else if (boxSize === 0) boxSize = size - o;
    if (boxSize < 8) break;
    if (type === "moov") {
      moov = { start: o, size: boxSize };
      break;
    }
    o += boxSize;
  }
  if (!moov) throw new Error("No 'moov' box found: not an MP4, or a fragmented one.");
  if (moov.size > 64e6) throw new Error("The MP4 header is too large to read here.");
  const v = await range(url, moov.start, moov.start + moov.size);
  const root = [...boxes(v, 0, v.byteLength)][0];
  for (const trak of boxes(v, root.start, root.end)) {
    if (trak.type !== "trak") continue;
    const mdia = child(v, trak, "mdia");
    const hdlr = mdia && child(v, mdia, "hdlr");
    if (!mdia || !hdlr || fourcc(v, hdlr.start + 8) !== "vide") continue;
    const mdhd = child(v, mdia, "mdhd");
    let duration: number | undefined;
    if (mdhd) {
      const ver = v.getUint8(mdhd.start);
      const timescale = v.getUint32(mdhd.start + (ver === 1 ? 20 : 12));
      const dur = ver === 1 ? Number(v.getBigUint64(mdhd.start + 24)) : v.getUint32(mdhd.start + 16);
      if (timescale) duration = dur / timescale;
    }
    const stbl = child(v, child(v, mdia, "minf") ?? mdia, "stbl");
    if (!stbl) continue;
    const stsd = child(v, stbl, "stsd");
    const stsz = child(v, stbl, "stsz");
    const frames = stsz ? v.getUint32(stsz.start + 8) : undefined;
    if (!stsd) continue;
    const entry = [...boxes(v, stsd.start + 8, stsd.end)][0];
    const type = fourcc(v, entry.start - 4);
    const width = v.getUint16(entry.start + 24);
    const height = v.getUint16(entry.start + 26);
    let codec = type;
    const config = [...boxes(v, entry.start + 78, entry.end)];
    const avcC = config.find((c) => c.type === "avcC");
    if (avcC) codec = `${type}.${hex2(v.getUint8(avcC.start + 1))}${hex2(v.getUint8(avcC.start + 2))}${hex2(v.getUint8(avcC.start + 3))}`;
    else if (type === "hvc1" || type === "hev1") codec = `${type}.1.6.L93.B0`; // a typical Main profile string, to ask the browser
    else if (type === "av01") codec = "av01.0.08M.08";
    else if (type === "vp09") codec = "vp09.00.10.08";
    const probe = document.createElement("video");
    const playable = probe.canPlayType(`video/mp4; codecs="${codec}"`);
    return {
      codec, codecName: CODEC_NAMES[type] ?? type, width, height, frames, duration,
      fps: frames && duration ? frames / duration : undefined, playable,
    };
  }
  throw new Error("No video track found in the MP4.");
}

const MEDIA_ERRORS: Record<number, string> = {
  1: "loading was aborted",
  2: "a network error stopped the download",
  3: "the video could not be decoded (codec or corrupt data)",
  4: "the source could not be loaded: blocked (cross-origin) or a format this browser can't play",
};

export type VideoStatus =
  | { state: "loading" }
  | { state: "ready"; width: number; height: number; duration: number }
  | { state: "error"; message: string };

/**
 * A video asset (or any URL) in a <video> element requested in CORS mode, with its live status, the
 * actual error if one happens, the file's codec and whether this browser can decode it, and a direct
 * link. `onVideo` hands over the element, e.g. to sync it with the figlets clock
 * (video.currentTime = clock.t - offset inside useClockFrame).
 */
export function VideoPlayer({
  assetId,
  url,
  height = 360,
  showInfo = true,
  onVideo,
}: {
  assetId?: string;
  url?: string;
  height?: number;
  showInfo?: boolean;
  onVideo?: (v: HTMLVideoElement | null) => void;
}) {
  const src = useAsync(async () => (url ? { url, size: 0 } : assetId ? resolveAssetUrl(assetId) : Promise.reject(new Error("No video given"))), [assetId, url]);
  const info = useAsync(async () => {
    const s = src.data;
    if (!s) return undefined;
    let size = s.size;
    if (!size) {
      const head = await fetch(s.url, { method: "HEAD" });
      size = Number(head.headers.get("content-length") ?? 0);
    }
    return mp4Info(s.url, size);
  }, [src.data]);
  const [status, setStatus] = useState<VideoStatus>({ state: "loading" });
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    setStatus({ state: "loading" });
  }, [src.data?.url]);

  if (src.error) return <div className="dd-error">{src.error}</div>;
  const i = info.data;
  const fmtDur = (s?: number) => (s === undefined || !Number.isFinite(s) ? undefined : s >= 60 ? `${(s / 60).toFixed(1)} min` : `${s.toFixed(1)} s`);
  return (
    <div className="dd-video">
      {src.data && (
        <video
          ref={(v) => {
            ref.current = v;
            onVideo?.(v);
          }}
          src={src.data.url}
          crossOrigin="anonymous"
          controls
          preload="metadata"
          playsInline
          style={{ width: "100%", maxHeight: height, background: "#000", borderRadius: 6, display: "block" }}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            setStatus({ state: "ready", width: v.videoWidth, height: v.videoHeight, duration: v.duration });
          }}
          onError={(e) => {
            const err = e.currentTarget.error;
            const why = err ? MEDIA_ERRORS[err.code] ?? `error ${err.code}` : "unknown error";
            setStatus({ state: "error", message: `Error ${err?.code ?? "?"}: ${why}${err?.message ? ` (${err.message})` : ""}` });
          }}
        />
      )}
      {status.state === "error" && (
        <div className="dd-error">
          {status.message}
          {i && !i.playable ? ` This file is ${i.codecName}, which this browser can't decode.` : ""}
        </div>
      )}
      {showInfo && (
        <KeyValue
          rows={[
            ["Status", status.state === "ready" ? "ready" : status.state === "loading" ? "loading…" : "failed"],
            ["Codec", i ? `${i.codecName} (${i.codec})${i.playable ? "" : " · not playable in this browser"}` : info.error ? `unknown (${info.error})` : "reading…"],
            ["Size", i ? `${i.width}×${i.height}` : status.state === "ready" ? `${status.width}×${status.height}` : undefined],
            ["Frames", i?.frames?.toLocaleString()],
            ["Duration", fmtDur(i?.duration ?? (status.state === "ready" ? status.duration : undefined))],
            ["Frame rate", i?.fps ? `${i.fps.toFixed(2)} fps` : undefined],
            ["File", src.data ? <a href={src.data.url} target="_blank" rel="noreferrer">Open the video ↗</a> : undefined],
          ]}
        />
      )}
    </div>
  );
}
