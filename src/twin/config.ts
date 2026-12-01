// The twin's config: public/hand.config.json, fetched at start (edit it and reload, no rebuild);
// the same file is bundled as the fallback. ?config=<file> loads another one.
import { useEffect, useState } from "react";
import bundled from "../../public/hand.config.json";

export type Vec3 = [number, number, number];

export interface Joint {
  length: number; // m, to the next joint (or the fingertip)
  maxDeg: number; // this joint's bend at closure 1
}

export interface FingerConfig {
  name: string;
  servo: number; // the servo that drives it (several fingers may share one)
  base: Vec3; // its first joint, hand frame
  points: Vec3; // the open finger's direction
  curls: Vec3; // the way the fingertip moves as it starts to close
  radius: number;
  joints: Joint[];
}

// The CAD (STEP -> GLB, tools/cad_to_glb.py): one node per link, its origin on its joint. See README.md.
export interface ModelConfig {
  url: string; // relative to the page, e.g. "hand.glb" in public/
  scale?: number; // to metres (0.001 for a model in mm)
  links: Record<string, string[]>; // finger name -> node names, proximal first
  axis?: Vec3; // each link node's joint axis in its own frame; default [1, 0, 0]
}

export interface HandConfig {
  servos: Record<string, { closedDeg: number }>;
  view?: { center: Vec3; size: number }; // what the camera frames: a box `size` m tall around `center`
  palm: { size: Vec3; center: Vec3; radius?: number };
  fingers: FingerConfig[];
  colors: { fingertipMaxNm: number };
  model: ModelConfig | null;
}

export const defaultConfig = bundled as unknown as HandConfig;

let loading: Promise<HandConfig> | null = null;

export function loadConfig(): Promise<HandConfig> {
  loading ??= (async () => {
    const name = new URLSearchParams(location.search).get("config") ?? "hand.config.json";
    try {
      const r = await fetch(name, { cache: "no-cache" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const c = (await r.json()) as Partial<HandConfig>;
      if (c.fingers && !Array.isArray(c.fingers)) throw new Error("fingers is not a list");
      return { ...defaultConfig, ...c };
    } catch (e) {
      console.warn(`${name}: ${(e as Error).message}; using the built-in config`);
      return defaultConfig;
    }
  })();
  return loading;
}

export function useConfig(): HandConfig {
  const [config, setConfig] = useState(defaultConfig);
  useEffect(() => {
    loadConfig().then(setConfig);
  }, []);
  return config;
}

// "thumb", "index + middle": the fingers a servo drives.
export function fingersOf(config: HandConfig, id: number): string {
  return config.fingers.filter((f) => f.servo === id).map((f) => f.name).join(" + ") || "—";
}
