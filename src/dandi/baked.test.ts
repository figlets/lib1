import { describe, expect, it } from "vitest";
import { decodeBaked, encodeBaked } from "./baked";

describe("baked data", () => {
  it("round-trips typed arrays compactly, and plain values as JSON", () => {
    const value = {
      name: "survey",
      sessions: [{ id: "a", trials: 223 }],
      rates: new Float32Array([1.5, 2.25, -3]),
      counts: new Uint16Array([1, 2, 65535]),
      big: new Float64Array(1000).map((_, i) => i / 3),
      missing: NaN,
    };
    const text = encodeBaked(value);
    expect(text).toContain('"$typed":"Float32Array"');
    expect(text.length).toBeLessThan(12_000); // 8000 bytes of float64 as base64, not 20+ kB of digits
    const back = decodeBaked<typeof value>(text);
    expect(back.name).toBe("survey");
    expect(back.sessions[0].trials).toBe(223);
    expect(back.rates).toBeInstanceOf(Float32Array);
    expect(Array.from(back.rates)).toEqual([1.5, 2.25, -3]);
    expect(Array.from(back.counts)).toEqual([1, 2, 65535]);
    expect(back.big[999]).toBeCloseTo(333);
    expect(back.missing).toBeNull();
  });
  it("keeps the alignment of a typed array taken from a larger buffer", () => {
    const buf = new Float32Array([0, 1, 2, 3, 4]);
    const back = decodeBaked<{ v: Float32Array }>(encodeBaked({ v: buf.subarray(2) }));
    expect(Array.from(back.v)).toEqual([2, 3, 4]);
  });
});
