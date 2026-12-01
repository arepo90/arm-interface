// Each servo's closure now (interpolated), measured and target, for the twin, its 2D fallback and
// the finger bars.
import { track } from "../buffers";
import { MODES, SF_HOMED } from "../link";
import { useApp } from "../store";
import type { FingerConfig, HandConfig } from "./config";

export interface ServoFrame {
  closure: number; // angle / closed limit
  target: number; // the target's, where it means something; else the closure
  gap: number; // target - angle, deg
  contactMs: number; // since the finger found an object (its grip began), ms; -1 while not gripping
  homed: boolean;
}

// Modes whose theta_d is a target (hold, cal, approach, grip, release, track, find).
const TARGET = [1, 5, 6, 7, 8, 9, 10];
const GRIP = MODES.indexOf("grip");

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

// When each servo's grip began (performance.now()), while it grips.
const gripSince = new Map<number, number>();

export function servoFrame(config: HandConfig, id: number): ServoFrame {
  const t = useApp.getState().t;
  const sample = track.at();
  let i = t ? t.servos.findIndex((s) => s.id === id) : -1;
  if (i < 0) i = id - 1;
  const st = t?.servos[i];
  const limit = st && st.limit > 0 ? st.limit : config.servos[String(id)]?.closedDeg || 120;
  const deg = sample?.deg[i] ?? 0;
  const mode = sample?.mode[i] ?? -1;
  const ref = TARGET.includes(mode) ? sample!.ref[i] : deg;
  const now = performance.now();
  if (!st || st.link !== 2 || st.mode !== GRIP) gripSince.delete(id);
  else if (!gripSince.has(id)) gripSince.set(id, now);
  const since = gripSince.get(id);
  return {
    closure: clamp(deg / limit, -0.1, 1.3),
    target: clamp(ref / limit, -0.1, 1.6),
    gap: ref - deg,
    contactMs: since === undefined ? -1 : now - since,
    homed: !!st && (st.flags & SF_HOMED) !== 0,
  };
}

const DEG = Math.PI / 180;

export function jointAngles(f: FingerConfig, closure: number): number[] {
  return f.joints.map((j) => closure * j.maxDeg * DEG);
}

// Fingertip colour: grey; when the finger finds an object it flashes red three times, then stays
// red while it grips (until it lets go or opens). The torque on the object is too noisy to colour
// by (friction and the spring tables' errors: 0.1-0.3 N*m in free motion).
const GREY: readonly [number, number, number] = [0.72, 0.75, 0.8];
const RED: readonly [number, number, number] = [0.95, 0.33, 0.35];
const FLASH_MS = 200; // each flash on, then off
const FLASHES = 3;
export function tipRed(contactMs: number): boolean {
  if (contactMs < 0) return false;
  return contactMs >= 2 * FLASHES * FLASH_MS || Math.floor(contactMs / FLASH_MS) % 2 === 0;
}
export function tipRgb(contactMs: number): readonly [number, number, number] {
  return tipRed(contactMs) ? RED : GREY;
}
