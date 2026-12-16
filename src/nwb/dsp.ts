// Signal processing for extracellular recordings (runs in the data workers): Butterworth high-pass
// as second-order sections, zero-phase filtering with odd-reflection padding, and a fast median for
// common median referencing. Ported from ephys-flythrough.

export type SOS = Float64Array; // packed sections: [b0, b1, b2, a1, a2] * nSections

/** Digital Butterworth high-pass via the bilinear transform (like scipy.signal.butter(..., output="sos")). */
export function butterHighpass(order: number, fc: number, fs: number): SOS {
  const wc = 2 * fs * Math.tan((Math.PI * fc) / fs); // pre-warped analog cutoff (rad/s)
  const sections: number[] = [];
  const k2 = 2 * fs;
  // analog low-pass prototype poles exp(iπ(2k+N-1)/(2N)), k = 1..N; take the upper half plus the real pole
  for (let k = 1; k <= Math.ceil(order / 2); k++) {
    const th = (Math.PI * (2 * k + order - 1)) / (2 * order);
    const pr = Math.cos(th), pi = Math.sin(th);
    // high-pass transform s -> wc / s: pole wc / p
    const den = pr * pr + pi * pi;
    const hr = (wc * pr) / den, hi = (-wc * pi) / den;
    // bilinear: z = (2fs + s) / (2fs - s)
    const nr = k2 + hr, ni = hi, dr = k2 - hr, di = -hi;
    const dd = dr * dr + di * di;
    const zr = (nr * dr + ni * di) / dd, zi = (ni * dr - nr * di) / dd;
    if (Math.abs(pi) < 1e-12) {
      // real pole -> first-order section, zero at z = 1
      let b = [1, -1, 0];
      const a1 = -zr, a2 = 0;
      const g = (b[0] - b[1] + b[2]) / (1 - a1 + a2); // gain at Nyquist (z = -1)
      b = b.map((v) => v / g);
      sections.push(b[0], b[1], b[2], a1, a2);
    } else {
      let b = [1, -2, 1];
      const a1 = -2 * zr, a2 = zr * zr + zi * zi;
      const g = (b[0] - b[1] + b[2]) / (1 - a1 + a2);
      b = b.map((v) => v / g);
      sections.push(b[0], b[1], b[2], a1, a2);
    }
  }
  return Float64Array.from(sections);
}

/** Digital Butterworth low-pass via the bilinear transform. */
export function butterLowpass(order: number, fc: number, fs: number): SOS {
  const wc = 2 * fs * Math.tan((Math.PI * fc) / fs), k2 = 2 * fs, sections: number[] = [];
  for (let k = 1; k <= Math.ceil(order / 2); k++) {
    const th = (Math.PI * (2 * k + order - 1)) / (2 * order);
    const hr = wc * Math.cos(th), hi = wc * Math.sin(th);          // low-pass transform s -> s / wc: pole wc·p
    const nr = k2 + hr, ni = hi, dr = k2 - hr, di = -hi, dd = dr * dr + di * di;
    const zr = (nr * dr + ni * di) / dd, zi = (ni * dr - nr * di) / dd;
    const real = Math.abs(hi) < 1e-9;
    let b = real ? [1, 1, 0] : [1, 2, 1];                           // zeros at z = −1
    const a1 = real ? -zr : -2 * zr, a2 = real ? 0 : zr * zr + zi * zi;
    const g = (b[0] + b[1] + b[2]) / (1 + a1 + a2);                 // unit gain at DC (z = 1)
    b = b.map((v) => v / g);
    sections.push(b[0], b[1], b[2], a1, a2);
  }
  return Float64Array.from(sections);
}

/**
 * Zero-phase Butterworth band-pass of one channel (e.g. the ripple band, 100–250 Hz): a high-pass at
 * `lo` then a low-pass at `hi` (`lo` 0 skips the high-pass). Returns a new array.
 */
export function bandpass(x: ArrayLike<number>, fs: number, lo: number, hi: number, order = 3): Float32Array {
  const n = x.length, out = new Float32Array(n);
  if (n < 8) return Float32Array.from(x);
  let cur = Float64Array.from(x);
  const pad = Math.min(n - 1, Math.round((3 * fs) / Math.max(1, lo || hi))), work = new Float64Array(n + 2 * pad);
  for (const sos of [lo > 0 ? butterHighpass(order, lo, fs) : null, hi > 0 && hi < fs / 2 ? butterLowpass(order, hi, fs) : null]) {
    if (!sos) continue;
    filtfilt(sos, cur, out, pad, work);
    cur = Float64Array.from(out);
  }
  out.set(cur);
  return out;
}

function sosfiltInPlace(sos: SOS, y: Float64Array) {
  for (let s = 0; s < sos.length; s += 5) {
    const b0 = sos[s], b1 = sos[s + 1], b2 = sos[s + 2], a1 = sos[s + 3], a2 = sos[s + 4];
    let z1 = 0, z2 = 0;
    for (let i = 0; i < y.length; i++) {
      const v = y[i], o = b0 * v + z1;
      z1 = b1 * v - a1 * o + z2;
      z2 = b2 * v - a2 * o;
      y[i] = o;
    }
  }
}

/** Zero-phase filtering (forward + backward) of x (length n) into out, with odd-reflection padding. */
export function filtfilt(sos: SOS, x: Float64Array, out: Float32Array, pad: number, work: Float64Array) {
  const n = x.length;
  pad = Math.min(pad, n - 1);
  const m = n + 2 * pad;
  const e = work.length >= m ? work.subarray(0, m) : new Float64Array(m);
  const x0 = x[0], xn = x[n - 1];
  for (let i = 0; i < n; i++) e[pad + i] = x[i] - x0;
  for (let i = 0; i < pad; i++) {
    e[pad - 1 - i] = -(x[i + 1] - x0); // 2*(x0-x0) - (x[i+1]-x0)
    e[pad + n + i] = 2 * (xn - x0) - (x[n - 2 - i] - x0);
  }
  sosfiltInPlace(sos, e);
  e.reverse();
  sosfiltInPlace(sos, e);
  e.reverse();
  for (let i = 0; i < n; i++) out[i] = e[pad + i];
}

/** Median of a[0..n) using quickselect on a scratch copy. */
export function median(a: Float32Array, n: number, tmp: Float32Array): number {
  for (let i = 0; i < n; i++) tmp[i] = a[i];
  let lo = 0, hi = n - 1;
  const k = n >> 1;
  while (lo < hi) {
    const p = tmp[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) {
      while (tmp[i] < p) i++;
      while (tmp[j] > p) j--;
      if (i <= j) { const t = tmp[i]; tmp[i] = tmp[j]; tmp[j] = t; i++; j--; }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
  return tmp[k];
}

/**
 * High-pass each channel (zero phase) and/or subtract the per-sample median across channels.
 * Input/output are interleaved samples x channels int16 ADC counts.
 */
export function processChunk(raw: Int16Array, nch: number, fs: number, hp: number, car: boolean, lp = 0): Int16Array {
  const rows = raw.length / nch;
  const doLp = lp > 0 && lp < fs / 2;
  if (hp <= 0 && !doLp && !car) return raw;
  const f = new Float32Array(raw.length);
  if (hp > 0 || doLp) {
    // zero-phase high-pass and/or low-pass (a band-pass when both), channel by channel
    const stages = [hp > 0 ? butterHighpass(3, hp, fs) : null, doLp ? butterLowpass(3, lp, fs) : null].filter((x): x is SOS => !!x);
    const pad = Math.min(rows - 1, Math.round((fs / Math.max(1, hp || lp)) * 3) + 64);
    const col = new Float64Array(rows), oc = new Float32Array(rows), work = new Float64Array(rows + 2 * pad);
    for (let c = 0; c < nch; c++) {
      for (let i = 0; i < rows; i++) col[i] = raw[i * nch + c];
      for (const sos of stages) { filtfilt(sos, col, oc, pad, work); for (let i = 0; i < rows; i++) col[i] = oc[i]; }
      for (let i = 0; i < rows; i++) f[i * nch + c] = col[i];
    }
  } else {
    for (let i = 0; i < raw.length; i++) f[i] = raw[i];
  }
  if (car) {
    const tmp = new Float32Array(nch);
    for (let i = 0; i < rows; i++) {
      const row = f.subarray(i * nch, i * nch + nch);
      const m = median(row, nch, tmp);
      for (let c = 0; c < nch; c++) row[c] -= m;
    }
  }
  const out = new Int16Array(raw.length);
  for (let i = 0; i < f.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(f[i])));
  return out;
}
