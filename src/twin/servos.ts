// Each servo's closure now (interpolated), measured and target, for the twin, its 2D fallback and
// the finger bars.
import { track } from "../buffers";
import { SF_HOMED } from "../link";
import { useApp } from "../store";
import type { FingerConfig, HandConfig } from "./config";

export interface ServoFrame {
  closure: number; // angle / closed limit
  target: number; // the target's, where it means something; else the closure
  gap: number; // target - angle, deg
  object: number; // torque on the object, N*m
  homed: boolean;
}

// Modes whose theta_d is a target (hold, cal, approach, grip, release, track, find), and those
// where the torque on the object means something (hold, torque, approach, grip, track).
const TARGET = [1, 5, 6, 7, 8, 9, 10];
const OBJECT = [1, 4, 6, 7, 9];

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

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
  return {
    closure: clamp(deg / limit, -0.1, 1.3),
    target: clamp(ref / limit, -0.1, 1.6),
    gap: ref - deg,
    object: st && st.link === 2 && OBJECT.includes(st.mode) ? Math.max(st.object, 0) : 0,
    homed: !!st && (st.flags & SF_HOMED) !== 0,
  };
}

const DEG = Math.PI / 180;

export function jointAngles(f: FingerConfig, closure: number): number[] {
  return f.joints.map((j) => closure * j.maxDeg * DEG);
}

// Torque on the object -> fingertip colour: grey, amber, red at max.
const STOPS = [[0.72, 0.75, 0.8], [0.96, 0.65, 0.14], [0.95, 0.33, 0.35]];
export function torqueRgb(nm: number, max: number): [number, number, number] {
  const f = clamp(nm / (max || 1), 0, 1) * 2;
  const k = Math.min(Math.floor(f), 1);
  const a = STOPS[k];
  const b = STOPS[k + 1];
  const u = f - k;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}
