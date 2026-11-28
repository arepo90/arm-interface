// A tunable setting of the firmware: its value from the P lines, a slider and steppers; a change
// is sent as "set <name> <value>" once the slider rests (0.45 s), and shows until the P line
// confirms it (or the ERR).
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useApp } from "../store";
import { fmt, useLive } from "./kit";

export interface ParamSpec {
  name: string;
  label: string;
  unit: string;
  min: number; // the slider's range (the firmware may allow more)
  max: number;
  step: number;
  help?: string;
}

const digitsOf = (step: number) => Math.max(0, -Math.floor(Math.log10(step) + 1e-9));

export function Param({ p, run, err }: { p: ParamSpec; run: (line: string) => void; err: boolean }) {
  const live = useLive();
  const value = useApp((s) => s.settings[p.name]);
  const [draft, setDraft] = useState<number | null>(null);
  const timer = useRef(0);
  const d = digitsOf(p.step);

  // The P line (or an ERR) settles the draft.
  useEffect(() => {
    if (draft !== null && value !== undefined && Math.abs(value - draft) < p.step / 2) setDraft(null);
  }, [value, draft, p.step]);
  useEffect(() => {
    if (err) setDraft(null);
  }, [err]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const change = (v: number) => {
    const next = Math.round(Math.min(Math.max(v, p.min), p.max) / p.step) * p.step;
    setDraft(next);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => run(`set ${p.name} ${next.toFixed(d)}`), 450);
  };

  const shown = draft ?? value;
  const known = shown !== undefined;
  const pct = known ? ((Math.min(Math.max(shown, p.min), p.max) - p.min) / (p.max - p.min)) * 100 : 0;
  return (
    <div className="param">
      <div className="param-top">
        <b>{p.label}</b>
        <code>{p.name}</code>
        <span className="grow" />
        <span className={`val${draft !== null ? " pending" : ""}`}>
          {known ? fmt(shown, d) : "…"}
          {p.unit && <span className="unit">{p.unit}</span>}
        </span>
      </div>
      {p.help && <p className="help">{p.help}</p>}
      <div className="param-ctl">
        <button className="step" aria-label={`${p.label} down`} disabled={!live || !known} onClick={() => change((shown ?? p.min) - p.step)}>−</button>
        <input
          className="slider"
          type="range"
          aria-label={p.label}
          min={p.min}
          max={p.max}
          step={p.step}
          value={known ? Math.min(Math.max(shown, p.min), p.max) : p.min}
          disabled={!live || !known}
          style={{ "--p": `${pct}%` } as CSSProperties}
          onChange={(e) => change(Number(e.target.value))}
        />
        <button className="step" aria-label={`${p.label} up`} disabled={!live || !known} onClick={() => change((shown ?? p.min) + p.step)}>+</button>
      </div>
    </div>
  );
}
