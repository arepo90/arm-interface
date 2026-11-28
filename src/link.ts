// The phone link (teensy_reg/src/hand_link.h, the contract): the frames the display's ESP32 notifies
// over Bluetooth, decoded into display units, and encoded the same way for the demo and the tests.
// Over Bluetooth the frames carry no crc; a frame's length follows from its type byte.

export const HL_VERSION = 1;
export const SERVOS = 3;
export const SERVO_BYTES = 25;
export const T_BYTES = 22 + SERVOS * SERVO_BYTES; // 97
export const VOICE_CLASSES = 20;
export const V_BYTES = 6 + VOICE_CLASSES; // 26
export const F_BANDS = 40;
export const F_FRAMES = 2;
export const F_BYTES = 1 + F_FRAMES * F_BANDS; // 81
export const H_SAMPLES = 5;
export const H_BYTES = 1 + H_SAMPLES * 6; // 31
export const G_SAMPLES = 20;
export const G_BYTES = 1 + 4 + G_SAMPLES * 2; // 45
export const E_BYTES = 12;
export const TEXT_MAX = 100;
export const NONE = 255;

export const ST_VOICE = 1;
export const ST_SPECTRO = 2;
export const ST_FIELD = 4;
export const ST_EMG = 8;

export const IN_VOICE = 1;
export const IN_AWAKE = 2;
export const IN_EMG = 4;
export const IN_HALL = 8;
export const IN_HALL_FOUND = 16;
export const IN_FOLLOWING = 32;
export const IN_HALL_FAKE = 64;

export const SF_HOMED = 1;
export const SF_TABLE = 2;
export const SF_LIMIT = 4;
export const SF_DIR = 8;
export const SF_HOMING = 16;
export const SF_CHECK = 32;

export const E_TEENSY = 1;

// HL_DO_*: the e-ink's word for what the hand does.
export const ACTIONS = ["NO POWER", "HOMING", "CLOSING", "OPENING", "GRIPPING", "CHECK HAND", "HOLDING", "OPEN", "MOTORS OFF"];
export const DO_NO_POWER = 0;
export const DO_HOMING = 1;
export const DO_CLOSING = 2;
export const DO_OPENING = 3;
export const DO_GRIPPING = 4;
export const DO_CHECK_HAND = 5;
export const DO_HOLDING = 6;
export const DO_OPEN = 7;
export const DO_MOTORS_OFF = 8;
// HL_ELBOW_*
export const ELBOW = ["off", "no sensor", "not calibrated", "following", "paused", "bend it", "straighten", "held"];
// hc_mode, and the servo links
export const MODES = ["off", "hold", "open", "home", "torque", "cal", "approach", "grip", "release", "track", "find"];
export const LINKS = ["offline", "idle", "active"];
// lib/kws/kws_labels.h
export const WORDS = [
  "silence", "unknown", "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "computer", "open", "close", "hold", "release", "point", "rest", "stop",
];
// The inputs' tunable settings as the firmware starts them (default_settings() in src/main.c, with
// HALL_OPEN_MT / HALL_CLOSED_MT and lib/handin's defaults), in the units "set" takes (PARAMS' scale:
// seconds shown as ms, fractions as %): [value, unit].
export const DEFAULTS: Record<string, [number, string]> = {
  voice_threshold: [0.7, ""],
  hall_open: [1.5, "mT"],
  hall_closed: [20, "mT"],
  hall_gamma: [1, ""],
  hall_dead: [5, "%"],
  hall_tau: [30, "ms"],
  emg_clench: [0, "counts"],
  emg_relax: [0, "counts"],
  emg_env_tau: [50, "ms"],
  emg_hold: [30, "ms"],
  emg_refractory: [800, "ms"],
};

export interface Servo {
  id: number;
  link: number; // 0 offline, 1 idle (position mode), 2 active (Teensy control)
  mode: number; // MODES index, -1 not active
  flags: number; // SF_*
  deg: number; // angle, positive closes
  ref: number; // the impedance target
  limit: number; // the closed limit, deg (0: none)
  mA: number;
  refMA: number;
  duty: number; // %
  torque: number; // motor torque, N*m
  object: number; // torque on the object (above the spring baseline), N*m
  grip: number; // the grip asked for while gripping, N*m
  volts: number;
  temp: number; // deg C
  alarm: number;
}

export interface Telemetry {
  ms: number; // Teensy uptime
  action: number; // DO_*
  elbow: number; // ELBOW index
  inputs: number; // IN_*
  closure: number | null; // elbow closure, %
  field: number; // filtered |B|, mT
  battery: number | null; // %
  load: number; // loop()'s CPU load, %
  emg: number; // the EMG signal smoothed (emg_env_tau), ADC counts
  emgThr: number; // the clench line, emg_clench (0: not calibrated)
  grip: number; // the grip setting, N*m
  gripMax: number;
  heard: number | null; // WORDS index of the last command word
  heardN: number; // words heard so far (wraps at 256)
  servos: Servo[];
}

export interface Voice {
  run: number;
  awake: number; // network runs (160 ms) left listening after the wake word
  level: number; // dBFS
  peak: number;
  noise: number;
  threshold: number; // 0..1
  probs: number[]; // 0..1, WORDS order
}

export interface Spectro {
  n: number; // the first frame's number (wraps at 256)
  frames: Uint8Array; // F_FRAMES x F_BANDS, low band first, each 2 x (dB + 100)
}

export interface Field {
  n: number; // the first reading's number (wraps at 256)
  xyz: number[]; // H_SAMPLES x (x, y, z), mT
}

export interface Emg {
  n: number; // the first reading's number (wraps at 256)
  env: number; // the signal smoothed (emg_env_tau) at the last reading, ADC counts
  thr: number; // the clench line, emg_clench (0: not calibrated)
  raw: number[]; // G_SAMPLES readings (500 Hz), 12-bit ADC counts
}

export interface Esp {
  teensy: boolean; // the Teensy polled in the last 2 s
  queued: number; // command lines waiting for it
  bad: number; // I2C packets rejected
  frames: number; // e-ink frames shown
  ms: number; // ESP32 uptime
  mtu: number; // the connection's ATT MTU
}

export type Frame =
  | { type: "T"; t: Telemetry }
  | { type: "V"; v: Voice }
  | { type: "F"; f: Spectro }
  | { type: "H"; h: Field }
  | { type: "G"; g: Emg }
  | { type: "M"; text: string }
  | { type: "E"; e: Esp };

const T = 84, V = 86, F = 70, H = 72, G = 71, M = 77, E = 69;

// lib/handin's hi_hall_step: the filtered |B| -> the elbow's closure 0..1, between the open and
// closed fields with a dead band at each end, bent by gamma. For the elbow view's curve and the demo.
export function hallClosure(b: number, open: number, closed: number, dead: number, gamma: number): number {
  if (!(closed !== open) || !Number.isFinite(open + closed)) return 0;
  const d = Math.min(Math.max(dead, 0), 0.45);
  const x = Math.min(Math.max(((b - open) / (closed - open) - d) / (1 - 2 * d), 0), 1);
  return gamma > 0 && gamma !== 1 ? x ** gamma : x;
}

// The EMG view's Set relaxed / Set clenched: the lines from the resting level (the smoothed
// signal's mean over 1 s) and the peak (its max over 1 s), null when not recorded. Both known:
// relax 30 % and clench 60 % of the way from rest to peak; one: 3 % of the ADC's 4095 beside it.
export function emgLines(rest: number | null, peak: number | null): { relax?: number; clench?: number } {
  if (rest !== null && peak !== null) return { relax: Math.round(rest + 0.3 * (peak - rest)), clench: Math.round(rest + 0.6 * (peak - rest)) };
  if (rest !== null) return { relax: Math.round(rest + 0.03 * 4095) };
  if (peak !== null) return { clench: Math.round(peak - 0.03 * 4095) };
  return {};
}

export const EMG_GAP = 20; // counts: a dragged line keeps the clench line this far above relax

// Where each EMG line may be dragged: clench above relax, relax below clench (once clench is set).
export function emgRange(relax: number, clench: number): { clench: [number, number]; relax: [number, number] } {
  return { clench: [relax + EMG_GAP, 4095], relax: [0, clench > 0 ? Math.max(0, clench - EMG_GAP) : 4095] };
}

// ---- decoding --------------------------------------------------------------------------------

function view(b: Uint8Array) {
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

// p: the 'T' payload, after the type and version bytes.
export function decodeT(p: Uint8Array): Telemetry {
  const d = view(p);
  const servos: Servo[] = [];
  for (let k = 0; k < SERVOS; k++) {
    const o = 22 + k * SERVO_BYTES;
    servos.push({
      id: p[o], link: p[o + 1], mode: d.getInt8(o + 2), flags: p[o + 3],
      deg: d.getInt16(o + 4, true) / 10, ref: d.getInt16(o + 6, true) / 10, limit: d.getInt16(o + 8, true) / 10,
      mA: d.getInt16(o + 10, true), refMA: d.getInt16(o + 12, true), duty: d.getInt16(o + 14, true) / 10,
      torque: d.getInt16(o + 16, true) / 1000, object: d.getInt16(o + 18, true) / 1000,
      grip: d.getInt16(o + 20, true) / 1000, volts: p[o + 22] / 10, temp: p[o + 23], alarm: p[o + 24],
    });
  }
  return {
    ms: d.getUint32(0, true), action: p[4], elbow: p[5], inputs: p[6], closure: p[7] === NONE ? null : p[7],
    field: d.getUint16(8, true) / 100, battery: p[10] === NONE ? null : p[10], load: p[11],
    emg: d.getUint16(12, true), emgThr: d.getUint16(14, true), grip: d.getUint16(16, true) / 1000,
    gripMax: d.getUint16(18, true) / 1000, heard: p[20] === NONE ? null : p[20], heardN: p[21], servos,
  };
}

export function decodeV(p: Uint8Array): Voice {
  const d = view(p);
  return {
    run: p[0], awake: p[1], level: d.getInt8(2), peak: d.getInt8(3), noise: d.getInt8(4), threshold: p[5] / 100,
    probs: Array.from(p.subarray(6, 6 + VOICE_CLASSES), (x) => x / 255),
  };
}

export function decodeF(p: Uint8Array): Spectro {
  return { n: p[0], frames: p.slice(1, F_BYTES) };
}

export function decodeH(p: Uint8Array): Field {
  const d = view(p);
  const xyz: number[] = [];
  for (let i = 0; i < H_SAMPLES * 3; i++) xyz.push(d.getInt16(1 + 2 * i, true) / 100);
  return { n: p[0], xyz };
}

export function decodeG(p: Uint8Array): Emg {
  const d = view(p);
  const raw: number[] = [];
  for (let i = 0; i < G_SAMPLES; i++) raw.push(d.getUint16(5 + 2 * i, true));
  return { n: p[0], env: d.getUint16(1, true), thr: d.getUint16(3, true), raw };
}

export function decodeE(p: Uint8Array): Esp {
  const d = view(p);
  return {
    teensy: (p[0] & E_TEENSY) !== 0, queued: p[1], bad: d.getUint16(2, true), frames: d.getUint16(4, true),
    ms: d.getUint32(6, true), mtu: d.getUint16(10, true),
  };
}

// Bytes the frame at b[i] takes, its type byte included; 0 not a frame; -1 not known yet.
function frameLength(b: Uint8Array, i: number, end: number): number {
  switch (b[i]) {
    case T: return 2 + T_BYTES;
    case V: return 1 + V_BYTES;
    case F: return 1 + F_BYTES;
    case H: return 1 + H_BYTES;
    case G: return 1 + G_BYTES;
    case E: return 2 + E_BYTES;
    case M: return i + 1 >= end ? -1 : b[i + 1] <= TEXT_MAX ? 2 + b[i + 1] : 0;
  }
  return 0;
}

// A whole frame -> its contents, or null when it can't be one (a wrong version, values out of
// range: garbage that happened to start with a type byte).
export function decodeFrame(b: Uint8Array): Frame | null {
  switch (b[0]) {
    case T: {
      if (b[1] !== HL_VERSION) return null;
      const t = decodeT(b.subarray(2));
      if (t.action >= ACTIONS.length || t.elbow >= ELBOW.length) return null;
      for (const s of t.servos) if (s.link > 2 || s.mode < -1 || s.mode >= MODES.length) return null;
      return { type: "T", t };
    }
    case V: {
      const v = decodeV(b.subarray(1));
      return v.threshold > 1 ? null : { type: "V", v };
    }
    case F: return { type: "F", f: decodeF(b.subarray(1)) };
    case H: return { type: "H", h: decodeH(b.subarray(1)) };
    case G: {
      const g = decodeG(b.subarray(1));
      return g.raw.some((x) => x > 4095) ? null : { type: "G", g };
    }
    case E: return b[1] === HL_VERSION ? { type: "E", e: decodeE(b.subarray(2)) } : null;
    case M: {
      // The console's lines are plain ASCII: anything else is garbage that started with an 'M'.
      const text = b.subarray(2, 2 + b[1]);
      return text.every((c) => (c >= 32 && c < 127) || c === 10 || c === 13 || c === 9)
        ? { type: "M", text: String.fromCharCode(...text) } : null;
    }
  }
  return null;
}

// The notification stream -> frames. A notification may hold several frames or part of one; a
// byte that starts no frame is skipped (resync).
export class Parser {
  private buf = new Uint8Array(1024);
  private end = 0;
  skipped = 0;

  push(data: Uint8Array): Frame[] {
    if (this.end + data.length > this.buf.length) {
      const bigger = new Uint8Array(Math.max(this.buf.length * 2, this.end + data.length));
      bigger.set(this.buf.subarray(0, this.end));
      this.buf = bigger;
    }
    this.buf.set(data, this.end);
    this.end += data.length;
    const out: Frame[] = [];
    let i = 0;
    while (i < this.end) {
      const n = frameLength(this.buf, i, this.end);
      if (n < 0 || (n > 0 && i + n > this.end)) break;
      const f = n > 0 ? decodeFrame(this.buf.subarray(i, i + n)) : null;
      if (!f) {
        i++;
        this.skipped++;
        continue;
      }
      out.push(f);
      i += n;
    }
    this.buf.copyWithin(0, i, this.end);
    this.end -= i;
    return out;
  }

  reset() {
    this.end = 0;
  }
}

// 'M' text -> whole lines (a line may span frames).
export class Lines {
  private part = "";

  push(text: string): string[] {
    const lines = (this.part + text).split("\n");
    this.part = lines.pop() ?? "";
    if (this.part.length > 1000) this.part = "";
    return lines.map((l) => l.replace(/\r$/, "")).filter((l) => l.length > 0);
  }

  reset() {
    this.part = "";
  }
}

// ---- encoding (the demo, the tests) ------------------------------------------------------------

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(Math.round(v), lo), hi);
const u8 = (v: number) => clamp(v, 0, 255);
const i16 = (v: number) => clamp(v, -32768, 32767);
const u16 = (v: number) => clamp(v, 0, 65535);

export function encodeT(t: Telemetry): Uint8Array {
  const b = new Uint8Array(2 + T_BYTES);
  const d = new DataView(b.buffer, 2);
  b[0] = T;
  b[1] = HL_VERSION;
  d.setUint32(0, t.ms >>> 0, true);
  d.setUint8(4, t.action);
  d.setUint8(5, t.elbow);
  d.setUint8(6, t.inputs);
  d.setUint8(7, t.closure === null ? NONE : clamp(t.closure, 0, 100));
  d.setUint16(8, u16(t.field * 100), true);
  d.setUint8(10, t.battery === null ? NONE : clamp(t.battery, 0, 100));
  d.setUint8(11, u8(t.load));
  d.setUint16(12, u16(t.emg), true);
  d.setUint16(14, u16(t.emgThr), true);
  d.setUint16(16, u16(t.grip * 1000), true);
  d.setUint16(18, u16(t.gripMax * 1000), true);
  d.setUint8(20, t.heard === null ? NONE : t.heard);
  d.setUint8(21, t.heardN & 255);
  t.servos.forEach((s, k) => {
    const o = 22 + k * SERVO_BYTES;
    d.setUint8(o, s.id);
    d.setUint8(o + 1, s.link);
    d.setInt8(o + 2, s.mode);
    d.setUint8(o + 3, s.flags);
    d.setInt16(o + 4, i16(s.deg * 10), true);
    d.setInt16(o + 6, i16(s.ref * 10), true);
    d.setInt16(o + 8, i16(s.limit * 10), true);
    d.setInt16(o + 10, i16(s.mA), true);
    d.setInt16(o + 12, i16(s.refMA), true);
    d.setInt16(o + 14, i16(s.duty * 10), true);
    d.setInt16(o + 16, i16(s.torque * 1000), true);
    d.setInt16(o + 18, i16(s.object * 1000), true);
    d.setInt16(o + 20, i16(s.grip * 1000), true);
    d.setUint8(o + 22, u8(s.volts * 10));
    d.setUint8(o + 23, u8(s.temp));
    d.setUint8(o + 24, s.alarm);
  });
  return b;
}

export function encodeV(v: Voice): Uint8Array {
  const b = new Uint8Array(1 + V_BYTES);
  const d = new DataView(b.buffer, 1);
  b[0] = V;
  d.setUint8(0, v.run & 255);
  d.setUint8(1, v.awake);
  d.setInt8(2, clamp(v.level, -128, 127));
  d.setInt8(3, clamp(v.peak, -128, 127));
  d.setInt8(4, clamp(v.noise, -128, 127));
  d.setUint8(5, clamp(v.threshold * 100, 0, 100));
  v.probs.forEach((p, i) => d.setUint8(6 + i, u8(p * 255)));
  return b;
}

// frames: F_FRAMES x F_BANDS values in dB.
export function encodeF(n: number, db: ArrayLike<number>): Uint8Array {
  const b = new Uint8Array(1 + F_BYTES);
  b[0] = F;
  b[1] = n & 255;
  for (let i = 0; i < F_FRAMES * F_BANDS; i++) b[2 + i] = u8(2 * (db[i] + 100));
  return b;
}

// xyz: H_SAMPLES x (x, y, z) in mT.
export function encodeH(n: number, xyz: ArrayLike<number>): Uint8Array {
  const b = new Uint8Array(1 + H_BYTES);
  const d = new DataView(b.buffer, 1);
  b[0] = H;
  d.setUint8(0, n & 255);
  for (let i = 0; i < H_SAMPLES * 3; i++) d.setInt16(1 + 2 * i, i16(xyz[i] * 100), true);
  return b;
}

// raw: G_SAMPLES readings in ADC counts.
export function encodeG(n: number, env: number, thr: number, raw: ArrayLike<number>): Uint8Array {
  const b = new Uint8Array(1 + G_BYTES);
  const d = new DataView(b.buffer, 1);
  b[0] = G;
  d.setUint8(0, n & 255);
  d.setUint16(1, u16(env), true);
  d.setUint16(3, u16(thr), true);
  for (let i = 0; i < G_SAMPLES; i++) d.setUint16(5 + 2 * i, clamp(raw[i], 0, 4095), true);
  return b;
}

export function encodeE(e: Esp): Uint8Array {
  const b = new Uint8Array(2 + E_BYTES);
  const d = new DataView(b.buffer, 2);
  b[0] = E;
  b[1] = HL_VERSION;
  d.setUint8(0, e.teensy ? E_TEENSY : 0);
  d.setUint8(1, e.queued);
  d.setUint16(2, u16(e.bad), true);
  d.setUint16(4, e.frames & 0xffff, true);
  d.setUint32(6, e.ms >>> 0, true);
  d.setUint16(10, u16(e.mtu), true);
  return b;
}

// Text -> 'M' frames of at most TEXT_MAX bytes.
export function encodeM(text: string): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < text.length; i += TEXT_MAX) {
    const s = text.slice(i, i + TEXT_MAX);
    const b = new Uint8Array(2 + s.length);
    b[0] = M;
    b[1] = s.length;
    for (let k = 0; k < s.length; k++) b[2 + k] = s.charCodeAt(k) & 255;
    out.push(b);
  }
  return out;
}
