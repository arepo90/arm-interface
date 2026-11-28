// The notification stream: frames split over notifications (MTU 23 and 185), several in one, and
// garbage between them; the buffers the fast streams go into.
import { describe, expect, it } from "vitest";
import { emg, field, pushEmg, pushField, pushSpectro, spectro } from "../src/buffers";
import { Parser, type Frame } from "../src/link";
import { goldenE, goldenF, goldenG, goldenH, goldenM, goldenT, goldenV } from "./link.test";

const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

// The bytes in notifications of at most `size` bytes.
function feed(p: Parser, bytes: Uint8Array, size: number): Frame[] {
  const out: Frame[] = [];
  for (let i = 0; i < bytes.length; i += size) out.push(...p.push(bytes.slice(i, i + size)));
  return out;
}

const stream = () => cat(goldenT(), goldenV(), goldenM("# hello\n"), goldenF(), goldenH(), goldenG(), goldenE(), goldenM("OK\n"), goldenT());
const TYPES = ["T", "V", "M", "F", "H", "G", "E", "M", "T"];

describe("the stream parser", () => {
  for (const [mtu, size] of [[23, 20], [185, 182], [517, 514], [0, 1]]) {
    it(`reads frames split into ${size}-byte notifications${mtu ? ` (MTU ${mtu})` : ""}`, () => {
      const p = new Parser();
      const frames = feed(p, stream(), size);
      expect(frames.map((f) => f.type)).toEqual(TYPES);
      expect(p.skipped).toBe(0);
    });
  }

  it("reads several frames in one notification", () => {
    const p = new Parser();
    expect(p.push(stream()).map((f) => f.type)).toEqual(TYPES);
  });

  it("waits for an 'M' whose length byte hasn't come", () => {
    const p = new Parser();
    const m = goldenM("OK save\n");
    expect(p.push(m.subarray(0, 1))).toEqual([]);
    expect(p.push(m.subarray(1, 5))).toEqual([]);
    expect(p.push(m.subarray(5))).toEqual([{ type: "M", text: "OK save\n" }]);
  });

  it("resyncs after garbage, even garbage that starts like a frame", () => {
    const p = new Parser();
    const junk = new Uint8Array([0, 0x13, 0xff, 0x5a, 0x54, 9, 0x4d, 200, 0x45, 7]); // ..., 'T' v9, 'M' 200, 'E' v7
    const frames = feed(p, cat(junk, stream()), 20);
    expect(frames.map((f) => f.type)).toEqual(TYPES);
    expect(p.skipped).toBe(junk.length);
  });

  it("starts mid-frame (connected while the ESP32 was sending)", () => {
    const p = new Parser();
    const frames = feed(p, stream().subarray(40), 20);
    expect(frames.slice(-8).map((f) => f.type)).toEqual(TYPES.slice(1));
  });
});

describe("the fast streams' buffers", () => {
  it("turns spectrogram bytes into dB, a lost frame into a gap", () => {
    spectro.clear();
    const f = new Uint8Array(80).fill(120);
    pushSpectro(10, f, 40);
    pushSpectro(14, f, 40); // frames 12 and 13 lost
    expect(spectro.total).toBe(6);
    expect(spectro.data[spectro.at(0)]).toBe(-40);
    expect(Number.isNaN(spectro.data[spectro.at(2)])).toBe(true);
    expect(Number.isNaN(spectro.data[spectro.at(3)])).toBe(true);
  });

  it("keeps the field's |B| beside X, Y, Z, across the reading number's wrap", () => {
    field.clear();
    pushField(253, [3, 4, 0, 3, 4, 0, 3, 4, 0, 3, 4, 0, 3, 4, 0]);
    pushField(2, [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]); // 253 + 5 = 258 = 2
    expect(field.total).toBe(10);
    expect(field.data[field.at(9) + 3]).toBe(5);
    expect(field.data[field.at(0) + 3]).toBe(1);
  });

  it("interpolates the smoothed EMG and the clench line across a packet", () => {
    emg.clear();
    pushEmg(0, 10, 30, new Array(20).fill(400));
    pushEmg(20, 30, 50, new Array(20).fill(400));
    expect(emg.total).toBe(40);
    expect(emg.data[emg.at(0) + 1]).toBe(30);
    expect(emg.data[emg.at(10) + 1]).toBeCloseTo(20);
    expect(emg.data[emg.at(0) + 2]).toBe(50);
  });
});
