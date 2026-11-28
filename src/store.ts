// The app's state (zustand). Fast streams (spectrogram, field, history) live in buffers.ts.
import { create } from "zustand";
import type { Esp, Telemetry, Voice } from "./link";
import type { LinkKind, LinkStatus } from "./transport";

export type ViewName = "hand" | "motors" | "voice" | "elbow" | "emg" | "console";
export type InputView = "voice" | "elbow" | "emg";
export type LogKind = "msg" | "ok" | "err" | "param" | "sent" | "sys" | "other";

export interface LogLine {
  id: number;
  at: number; // Date.now()
  kind: LogKind;
  text: string;
}

export interface Heard {
  word: string;
  at: number; // Date.now()
}

export interface AppState {
  kind: LinkKind | null;
  link: LinkStatus;
  t: Telemetry | null;
  v: Voice | null;
  esp: Esp | null;
  stale: boolean; // connected, but no telemetry for STALE_MS
  skipped: number; // bytes the parser dropped to resync
  settings: Record<string, number>; // from P lines
  log: LogLine[];
  heard: Heard[];
  view: ViewName;
  inputView: InputView; // the Inputs tab's segment last shown
  sheet: "connect" | null;
  update: boolean; // a new version of the app is ready: reload
}

export const useApp = create<AppState>(() => ({
  kind: null,
  link: { state: "closed" },
  t: null,
  v: null,
  esp: null,
  stale: true,
  skipped: 0,
  settings: {},
  log: [],
  heard: [],
  view: "hand",
  inputView: "voice",
  sheet: null,
  update: false,
}));

export function show(view: ViewName) {
  useApp.setState(view === "voice" || view === "elbow" || view === "emg" ? { view, inputView: view } : { view });
}

const LOG_MAX = 600;
let logId = 0;

export function addLog(kind: LogKind, text: string): number {
  const line = { id: ++logId, at: Date.now(), kind, text };
  useApp.setState((s) => ({ log: s.log.length >= LOG_MAX ? [...s.log.slice(-LOG_MAX / 2), line] : [...s.log, line] }));
  return line.id;
}

export function lineKind(line: string): LogKind {
  if (line.startsWith("OK @") || line.startsWith("ERR @")) return "sys"; // the ESP32's answers
  if (line.startsWith("#")) return "msg";
  if (line.startsWith("OK")) return "ok";
  if (line.startsWith("ERR")) return "err";
  if (line.startsWith("P ") || line.startsWith("CAL ")) return "param";
  return "other";
}
