// The decoder against frames built byte by byte from teensy_reg/src/hand_link.h's offsets (not with
// link.ts's encoders), and the encoders against the same bytes.
import { describe, expect, it } from "vitest";
import {
  ACTIONS, DO_GRIPPING, ELBOW, EMG_GAP, Lines, WORDS, decodeFrame, emgLines, emgRange, encodeE, encodeG, encodeH, encodeT,
  encodeV, hallClosure, type Frame,
} from "../src/link";

const put16 = (b: Uint8Array, o: number, v: number) => {
  b[o] = v & 255;
  b[o + 1] = (v >> 8) & 255;
};
const put32 = (b: Uint8Array, o: number, v: number) => {
  put16(b, o, v & 0xffff);
  put16(b, o + 2, (v >>> 16) & 0xffff);
};
const chr = (c: string) => c.charCodeAt(0);

// 'T', HL_VERSION, then HL_TELEMETRY_BYTES (97): offsets HL_T_* and, per servo at 22 + 25 k, HL_S_*.
export function goldenT(): Uint8Array {
  const b = new Uint8Array(2 + 97);
  b[0] = chr("T");
  b[1] = 1;
  const p = b.subarray(2);
  put32(p, 0, 0x12345678); // HL_T_MS
  p[4] = DO_GRIPPING; // HL_T_ACTION
  p[5] = 3; // HL_T_ELBOW following
  p[6] = 1 | 8 | 16 | 32; // HL_T_INPUTS voice, hall, found, following
  p[7] = 64; // HL_T_CLOSURE %
  put16(p, 8, 1234); // HL_T_FIELD 12.34 mT
  p[10] = 80; // HL_T_BATTERY
  p[11] = 41; // HL_T_LOAD
  put16(p, 12, 300); // HL_T_EMG
  put16(p, 14, 900); // HL_T_EMG_THR
  put16(p, 16, 250); // HL_T_GRIP 0.25 N*m
  put16(p, 18, 800); // HL_T_GRIP_MAX
  p[20] = 14; // HL_T_HEARD "close"
  p[21] = 7; // HL_T_HEARD_N
  for (let k = 0; k < 3; k++) {
    const o = 22 + 25 * k;
    p[o] = k + 1; // HL_S_ID
    p[o + 1] = k === 2 ? 1 : 2; // HL_S_LINK
    p[o + 2] = k === 2 ? 0xff : 7; // HL_S_MODE: grip, or -1
    p[o + 3] = 0x0f; // HL_S_FLAGS
    put16(p, o + 4, -123 & 0xffff); // HL_S_DEG -12.3
    put16(p, o + 6, 1015); // HL_S_REF 101.5
    put16(p, o + 8, 1689); // HL_S_LIMIT 168.9
    put16(p, o + 10, -50 & 0xffff); // HL_S_MA
    put16(p, o + 12, 700); // HL_S_REF_MA
    put16(p, o + 14, -250 & 0xffff); // HL_S_DUTY -25.0 %
    put16(p, o + 16, 650); // HL_S_TORQUE 0.65 N*m
    put16(p, o + 18, -20 & 0xffff); // HL_S_OBJECT -0.02 N*m
    put16(p, o + 20, 250); // HL_S_GRIP
    p[o + 22] = 79; // HL_S_VOLTS 7.9 V
    p[o + 23] = 33 + k; // HL_S_TEMP
    p[o + 24] = 0x20; // HL_S_ALARM
  }
  return b;
}

// 'V', HL_VOICE_BYTES (26).
export function goldenV(): Uint8Array {
  const b = new Uint8Array(1 + 26);
  b[0] = chr("V");
  b[1] = 200; // HL_V_RUN
  b[2] = 12; // HL_V_AWAKE
  b[3] = -41 & 255; // HL_V_LEVEL
  b[4] = -30 & 255; // HL_V_PEAK
  b[5] = -45 & 255; // HL_V_NOISE
  b[6] = 70; // HL_V_THRESHOLD %
  b[7 + 14] = 255; // HL_V_PROBS: "close" certain
  return b;
}

// 'F', n, HL_F_FRAMES x HL_F_BANDS bands of 2 x (dB + 100).
export function goldenF(): Uint8Array {
  const b = new Uint8Array(1 + 81);
  b[0] = chr("F");
  b[1] = 250;
  b[2] = 0; // -100 dB
  b[3] = 255; // +27.5 dB
  b[2 + 40] = 120; // the second frame's first band: -40 dB
  return b;
}

// 'H', n, HL_H_SAMPLES x (x, y, z) i16 0.01 mT.
export function goldenH(): Uint8Array {
  const b = new Uint8Array(1 + 31);
  b[0] = chr("H");
  b[1] = 10;
  for (let i = 0; i < 5; i++) {
    put16(b, 2 + 6 * i, -150 & 0xffff);
    put16(b, 4 + 6 * i, 2000 + i);
    put16(b, 6 + 6 * i, 32767);
  }
  return b;
}

// 'G', n, env, threshold, HL_G_SAMPLES u16 readings.
export function goldenG(): Uint8Array {
  const b = new Uint8Array(1 + 45);
  b[0] = chr("G");
  b[1] = 40;
  put16(b, 2, 35);
  put16(b, 4, 105);
  for (let i = 0; i < 20; i++) put16(b, 6 + 2 * i, 400 + i);
  return b;
}

// 'E', HL_VERSION, HL_STATUS_BYTES (12): HL_E_*.
export function goldenE(): Uint8Array {
  const b = new Uint8Array(2 + 12);
  b[0] = chr("E");
  b[1] = 1;
  b[2] = 1; // HL_E_FLAGS: HL_E_TEENSY
  b[3] = 2; // HL_E_QUEUED
  put16(b, 4, 258); // HL_E_BAD
  put16(b, 6, 0x0304); // HL_E_FRAMES
  put32(b, 8, 0x0a0b0c0d); // HL_E_MS
  put16(b, 12, 247); // HL_E_MTU
  return b;
}

export function goldenM(text: string): Uint8Array {
  const b = new Uint8Array(2 + text.length);
  b[0] = chr("M");
  b[1] = text.length;
  for (let i = 0; i < text.length; i++) b[2 + i] = text.charCodeAt(i);
  return b;
}

const as = <T extends Frame["type"]>(f: Frame | null, type: T) => {
  expect(f?.type).toBe(type);
  return f as Extract<Frame, { type: T }>;
};

describe("frames from hand_link.h", () => {
  it("decodes 'T' telemetry", () => {
    const { t } = as(decodeFrame(goldenT()), "T");
    expect(t).toMatchObject({
      ms: 0x12345678, action: DO_GRIPPING, elbow: 3, inputs: 57, closure: 64, field: 12.34, battery: 80, load: 41,
      emg: 300, emgThr: 900, grip: 0.25, gripMax: 0.8, heard: 14, heardN: 7,
    });
    expect(ACTIONS[t.action]).toBe("GRIPPING");
    expect(ELBOW[t.elbow]).toBe("following");
    expect(WORDS[t.heard!]).toBe("close");
    expect(t.servos[0]).toEqual({
      id: 1, link: 2, mode: 7, flags: 15, deg: -12.3, ref: 101.5, limit: 168.9, mA: -50, refMA: 700, duty: -25,
      torque: 0.65, object: -0.02, grip: 0.25, volts: 7.9, temp: 33, alarm: 0x20,
    });
    expect(t.servos[2]).toMatchObject({ id: 3, link: 1, mode: -1, temp: 35 });
  });

  it("decodes HL_NONE as no reading", () => {
    const b = goldenT();
    b[2 + 7] = 255;
    b[2 + 10] = 255;
    b[2 + 20] = 255;
    const { t } = as(decodeFrame(b), "T");
    expect([t.closure, t.battery, t.heard]).toEqual([null, null, null]);
  });

  it("refuses a 'T' of another version or out of range", () => {
    const b = goldenT();
    b[1] = 2;
    expect(decodeFrame(b)).toBeNull();
    const c = goldenT();
    c[2 + 4] = 9; // no HL_DO_ 9
    expect(decodeFrame(c)).toBeNull();
  });

  it("decodes 'V' voice", () => {
    const { v } = as(decodeFrame(goldenV()), "V");
    expect(v).toMatchObject({ run: 200, awake: 12, level: -41, peak: -30, noise: -45, threshold: 0.7 });
    expect(v.probs).toHaveLength(20);
    expect(v.probs[14]).toBe(1);
    expect(v.probs[0]).toBe(0);
  });

  it("decodes 'F' spectrogram frames", () => {
    const { f } = as(decodeFrame(goldenF()), "F");
    expect(f.n).toBe(250);
    expect(f.frames).toHaveLength(80);
    expect([f.frames[0] / 2 - 100, f.frames[1] / 2 - 100, f.frames[40] / 2 - 100]).toEqual([-100, 27.5, -40]);
  });

  it("decodes 'H' field readings", () => {
    const { h } = as(decodeFrame(goldenH()), "H");
    expect(h.n).toBe(10);
    expect(h.xyz.slice(0, 6)).toEqual([-1.5, 20, 327.67, -1.5, 20.01, 327.67]);
    expect(h.xyz).toHaveLength(15);
  });

  it("decodes 'G' EMG readings, and refuses more than 12 bits", () => {
    const { g } = as(decodeFrame(goldenG()), "G");
    expect(g).toMatchObject({ n: 40, env: 35, thr: 105 });
    expect(g.raw).toEqual(Array.from({ length: 20 }, (_, i) => 400 + i));
    const bad = goldenG();
    put16(bad, 6 + 2 * 7, 4096);
    expect(decodeFrame(bad)).toBeNull();
  });

  it("decodes 'E' the ESP32's status (12 bytes, MTU last)", () => {
    const { e } = as(decodeFrame(goldenE()), "E");
    expect(e).toEqual({ teensy: true, queued: 2, bad: 258, frames: 0x0304, ms: 0x0a0b0c0d, mtu: 247 });
    const b = goldenE();
    b[1] = 0;
    expect(decodeFrame(b)).toBeNull();
  });

  it("decodes 'M' text, and refuses what isn't ASCII text", () => {
    expect(as(decodeFrame(goldenM("OK set\n")), "M").text).toBe("OK set\n");
    const b = goldenM("OK\n");
    b[3] = 0x9c;
    expect(decodeFrame(b)).toBeNull();
  });

  it("encodes the same bytes", () => {
    const t = as(decodeFrame(goldenT()), "T").t;
    expect(encodeT(t)).toEqual(goldenT());
    expect(encodeV(as(decodeFrame(goldenV()), "V").v)).toEqual(goldenV());
    const h = as(decodeFrame(goldenH()), "H").h;
    expect(encodeH(h.n, h.xyz)).toEqual(goldenH());
    const g = as(decodeFrame(goldenG()), "G").g;
    expect(encodeG(g.n, g.env, g.thr, g.raw)).toEqual(goldenG());
    expect(encodeE(as(decodeFrame(goldenE()), "E").e)).toEqual(goldenE());
  });
});

describe("'M' lines", () => {
  it("joins a line split over frames and splits frames holding several", () => {
    const l = new Lines();
    expect(l.push("# voice: comp")).toEqual([]);
    expect(l.push("uter\nOK info\r\nP grip 0.25 N*m\n# par")).toEqual(["# voice: computer", "OK info", "P grip 0.25 N*m"]);
    expect(l.push("t\n")).toEqual(["# part"]);
  });
});

describe("the elbow's mapping (lib/handin hi_hall_step)", () => {
  it("is linear between the thresholds with a dead band, bent by gamma", () => {
    expect(hallClosure(1, 1.5, 20, 0.05, 1)).toBe(0);
    expect(hallClosure(30, 1.5, 20, 0.05, 1)).toBe(1);
    expect(hallClosure(1.5 + 18.5 * 0.5, 1.5, 20, 0.05, 1)).toBeCloseTo(0.5);
    expect(hallClosure(1.5 + 18.5 * 0.5, 1.5, 20, 0.05, 0.5)).toBeCloseTo(Math.sqrt(0.5));
    expect(hallClosure(1.5 + 18.5 * 0.05, 1.5, 20, 0.05, 1)).toBeCloseTo(0);
    expect(hallClosure(10, 20, 1.5, 0, 1)).toBeCloseTo((10 - 20) / (1.5 - 20)); // a field that shrinks
  });
});

describe("the EMG lines", () => {
  it("Set relaxed / Set clenched: 30 % and 60 % of the way from rest to peak, or 3 % of 4095 beside the one known", () => {
    expect(emgLines(1800, 2600)).toEqual({ relax: 2040, clench: 2280 });
    expect(emgLines(1800, null)).toEqual({ relax: 1923 });
    expect(emgLines(null, 2600)).toEqual({ clench: 2477 });
    expect(emgLines(null, null)).toEqual({});
  });

  it("dragged, the clench line stays above the relax line", () => {
    expect(emgRange(2000, 2300)).toEqual({ clench: [2000 + EMG_GAP, 4095], relax: [0, 2300 - EMG_GAP] });
    expect(emgRange(1923, 0).relax).toEqual([0, 4095]); // no clench line yet
    expect(emgRange(0, 0).clench[0]).toBe(EMG_GAP);
  });
});
