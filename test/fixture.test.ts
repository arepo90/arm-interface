// The decoder and the stream parser against the phone link's fixtures, whose values are in
// teensy_reg/src/hand_link.h's names and units: fixtures/phone.jsonl, a session of the Teensy firmware
// on the simulated hand (teensy_reg/test/main, make fixture: each packet's bytes, crc included, and
// the values the rig decoded from them), and fixtures/sim.jsonl, the laptop bridge's --sim frames with
// its decoder's values (tools/test_decode.py --write).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Parser, decodeFrame, type Frame } from "../src/link";

type Rec = Record<string, any>;

const load = (name: string): Rec[] =>
  readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const bytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
const none = (v: number) => (v === 255 ? null : v);

// The Bluetooth frame: the Teensy's packet without its crc, or the sim's frame.
const frameOf = (r: Rec) => (r.frame ? bytes(r.frame) : bytes(r.hex).subarray(0, -1));

// What decodeFrame must make of a record's bytes: its values in the app's units.
function expected(r: Rec): Frame {
  switch (r.type) {
    case "T":
      return {
        type: "T",
        t: {
          ms: r.ms, action: r.action, elbow: r.elbow, inputs: r.inputs, closure: none(r.closure), field: r.field / 100,
          battery: none(r.battery), load: r.load, emg: r.emg, emgThr: r.emg_thr, grip: r.grip / 1000,
          gripMax: r.grip_max / 1000, heard: none(r.heard), heardN: r.heard_n,
          servos: r.servos.map((s: Rec) => ({
            id: s.id, link: s.link, mode: s.mode, flags: s.flags, deg: s.deg / 10, ref: s.ref / 10, limit: s.limit / 10,
            mA: s.ma, refMA: s.ref_ma, duty: s.duty / 10, torque: s.torque / 1000, object: s.object / 1000,
            grip: s.grip / 1000, volts: s.volts / 10, temp: s.temp, alarm: s.alarm,
          })),
        },
      };
    case "V":
      return {
        type: "V",
        v: {
          run: r.run, awake: r.awake, level: r.level, peak: r.peak, noise: r.noise, threshold: r.threshold / 100,
          probs: r.probs.map((p: number) => p / 255),
        },
      };
    case "F": return { type: "F", f: { n: r.n, frames: Uint8Array.from(r.bands) } };
    case "H": return { type: "H", h: { n: r.n, xyz: r.xyz.map((v: number) => v / 100) } };
    case "G": return { type: "G", g: { n: r.n, env: r.env, thr: r.threshold, raw: r.raw } };
    case "M": return { type: "M", text: r.text };
    case "E":
      return {
        type: "E",
        e: { teensy: (r.flags & 1) !== 0, queued: r.queued, bad: r.bad, frames: r.frames, ms: r.ms, mtu: r.mtu },
      };
  }
  throw new Error(`not a frame: ${r.type}`);
}

const cat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

for (const [name, types] of [["phone.jsonl", "TVFHGM"], ["sim.jsonl", "TVFHGME"]]) {
  const records = load(name).filter((r) => "TVFHGME".includes(r.type));
  describe(name, () => {
    it(`has every frame type (${types})`, () => {
      expect([...new Set(records.map((r) => r.type))].sort().join("")).toBe([...types].sort().join(""));
    });

    it("decodes each frame to the fixture's values", () => {
      for (const r of records) expect(decodeFrame(frameOf(r)), `${r.type} at ${r.t}`).toEqual(expected(r));
    });

    for (const mtu of [23, 185, 247]) {
      it(`reads them back from one stream cut into notifications of MTU ${mtu}`, () => {
        const stream = cat(records.map(frameOf));
        const p = new Parser();
        const got: Frame[] = [];
        for (let i = 0; i < stream.length; i += mtu - 3) got.push(...p.push(stream.slice(i, i + mtu - 3)));
        expect(got).toEqual(records.map(expected));
        expect(p.skipped).toBe(0);
      });
    }
  });
}
