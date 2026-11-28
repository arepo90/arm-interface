// A card per servo: mode and flags, the angle against its target and closed limit, current with
// its last 20 s, torques, duty, temperature, supply, alarm; enable / free / stop / move.
import { type CSSProperties, useRef, useState } from "react";
import { currents, track } from "../buffers";
import { LINKS, MODES, SF_CHECK, SF_DIR, SF_HOMED, SF_HOMING, SF_LIMIT, SF_TABLE, type Servo } from "../link";
import { useApp } from "../store";
import { fingersOf, useConfig } from "../twin/config";
import { Icon } from "../ui/icons";
import { Reply, Sheet, cap, fmt, theme, useAsk, useCanvas, useCommand, useLive, useRaf } from "../ui/kit";

const FLAGS: [number, string][] = [[SF_HOMED, "homed"], [SF_TABLE, "springs"], [SF_LIMIT, "limit"], [SF_DIR, "direction"]];
const ACTIVE_MODES = [1, 4, 5, 6, 7, 8, 9, 10];

function Spark({ k }: { k: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useCanvas(ref, (g, w, h) => {
    const c = theme();
    g.clearRect(0, 0, w, h);
    const now = performance.now() / 1000;
    const span = 20;
    let hi = 300;
    for (let i = 0; i < currents.count; i++) {
      const o = currents.at(i);
      if (currents.data[o] < now - span) break;
      hi = Math.max(hi, Math.abs(currents.data[o + 1 + k]));
    }
    hi *= 1.15;
    const y = (v: number) => h - 2 - (Math.abs(v) / hi) * (h - 4);
    const x = (t: number) => w - ((now - 0.15 - t) / span) * w;
    g.strokeStyle = c.line;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, h - 1.5);
    g.lineTo(w, h - 1.5);
    g.stroke();
    const pts: [number, number][] = [];
    for (let i = currents.count - 1; i >= 0; i--) {
      const o = currents.at(i);
      if (currents.data[o] >= now - span - 1) pts.push([x(currents.data[o]), y(currents.data[o + 1 + k])]);
    }
    if (!pts.length) return;
    g.beginPath();
    pts.forEach(([px, py], i) => (i ? g.lineTo(px, py) : g.moveTo(px, py)));
    g.strokeStyle = c.accent;
    g.lineWidth = 2;
    g.lineJoin = "round";
    g.stroke();
    g.lineTo(pts[pts.length - 1][0], h);
    g.lineTo(pts[0][0], h);
    g.globalAlpha = 0.12;
    g.fillStyle = c.accent;
    g.fill();
    g.globalAlpha = 1;
  });
  return <canvas ref={ref} className="spark" aria-label="Current, last 20 s" />;
}

function TrackBar({ k, limit }: { k: number; limit: number }) {
  const run = useRef<HTMLElement>(null);
  const knob = useRef<HTMLElement>(null);
  const ghost = useRef<HTMLElement>(null);
  const span = Math.max(limit, 30);
  useRaf(() => {
    const s = track.at();
    if (!s) return;
    const at = (deg: number) => `${(Math.min(Math.max(deg / span, 0), 1) * 100).toFixed(2)}%`;
    const mode = s.mode[k];
    if (run.current) run.current.style.width = at(s.deg[k]);
    if (knob.current) knob.current.style.left = at(s.deg[k]);
    if (ghost.current) {
      ghost.current.style.left = at(s.ref[k]);
      ghost.current.style.opacity = mode >= 0 && Math.abs(s.ref[k] - s.deg[k]) > 1 ? "0.85" : "0";
    }
  });
  return (
    <div className="track" aria-hidden="true">
      <i className="rail" />
      <i className="run" ref={run} />
      {limit > 0 && <i className="limit" />}
      <i className="ghost" ref={ghost} />
      <i className="knob" ref={knob} />
    </div>
  );
}

function MoveSheet({ s, onClose, run }: { s: Servo; onClose: () => void; run: (line: string) => void }) {
  const max = s.limit > 0 ? s.limit : 180;
  const [deg, setDeg] = useState(Math.round(Math.min(Math.max(s.deg, 0), max)));
  return (
    <Sheet title={`Move M${s.id}`} onClose={onClose}>
      <div className="sheet-text">
        <p>A ramp to the angle at <b>move_speed</b>, clamped to the closed limit ({fmt(s.limit, 1)}°). The elbow waits for the arm fully bent before it follows again.</p>
      </div>
      <div className="card-head"><span className="label">Angle</span><span className="grow" /><span className="big num">{deg}<span className="unit">°</span></span></div>
      <input className="slider" type="range" min={0} max={Math.floor(max)} step={1} value={deg} aria-label="Angle"
        style={{ "--p": `${(deg / max) * 100}%` } as CSSProperties} onChange={(e) => setDeg(Number(e.target.value))} />
      <div className="row4" style={{ margin: "8px 0 18px" }}>
        {[0, 0.33, 0.67, 1].map((f) => (
          <button key={f} className="btn small" onClick={() => setDeg(Math.floor(max * f))}>{Math.round(f * 100)} %</button>
        ))}
      </div>
      <div className="row2">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" onClick={() => { run(`move ${s.id} ${deg}`); onClose(); }}>Move to {deg}°</button>
      </div>
    </Sheet>
  );
}

function ServoCard({ k }: { k: number }) {
  const config = useConfig();
  const s = useApp((st) => st.t?.servos[k]);
  const stale = useApp((st) => st.stale);
  const live = useLive();
  const cmd = useCommand();
  const [sheet, ask] = useAsk();
  const [moving, setMoving] = useState(false);
  const id = s?.id ?? k + 1;
  const active = s?.link === 2;
  const mode = !s ? "--" : s.link === 0 ? "offline" : active ? MODES[s.mode] ?? `mode ${s.mode}` : "idle";
  const modeCls = !s ? "" : s.link === 0 ? "bad" : active && ACTIVE_MODES.includes(s.mode) ? "on" : "";
  return (
    <section className={`card${stale ? " stale" : ""}`} aria-label={`Servo M${id}`}>
      <div className="servo-head">
        <span className={`servo-id${active ? " active" : ""}`}>M{id}</span>
        <span className="who">
          <b>{cap(fingersOf(config, id))}</b>
          <span>{s ? LINKS[s.link] : "no data"}{s && s.link > 0 && <> · {fmt(s.volts, 1)} V</>}</span>
        </span>
        <span className={`mode live ${modeCls}`}>{mode}</span>
      </div>
      <div className="flags live">
        {FLAGS.map(([bit, name]) => <span key={name} className={`flag${s && s.flags & bit ? " on" : ""}`}>{s && s.flags & bit ? <Icon name="check" size={12} /> : null}{name}</span>)}
        {s && s.flags & SF_HOMING ? <span className="flag on">homing</span> : null}
        {s && s.flags & SF_CHECK ? <span className="flag warn">check hand</span> : null}
      </div>
      <div className="live">
        <TrackBar k={k} limit={s?.limit ?? 0} />
        <div className="track-labels num">
          <span>angle <b>{fmt(s?.deg, 1)}°</b></span>
          <span>target <b>{active ? fmt(s?.ref, 1) : "--"}°</b></span>
          <span>limit <b>{s && s.limit > 0 ? fmt(s.limit, 1) : "--"}°</b></span>
        </div>
        <div className="current">
          <div>
            <span className="label">Current</span>
            <div className="v">{fmt(s?.mA)}<span className="unit">mA</span></div>
          </div>
          <Spark k={k} />
        </div>
        <div className="stats">
          <div className="stat"><span className="label">Motor torque</span><span className="v">{fmt(s?.torque, 2)}<span className="unit">N·m</span></span></div>
          <div className="stat"><span className="label">On object</span><span className="v">{fmt(s?.object, 2)}<span className="unit">N·m</span></span></div>
          <div className="stat"><span className="label">Duty</span><span className="v">{fmt(s?.duty, 1)}<span className="unit">%</span></span></div>
          <div className="stat"><span className="label">Temperature</span><span className={`v${s && s.temp >= 60 ? " warn-text" : ""}`}>{fmt(s?.temp)}<span className="unit">°C</span></span></div>
          <div className="stat"><span className="label">Ref current</span><span className="v">{fmt(s?.refMA)}<span className="unit">mA</span></span></div>
          <div className="stat"><span className="label">Alarm</span><span className={`v${s?.alarm ? " danger-text" : ""}`}>{s ? (s.alarm ? `0x${s.alarm.toString(16).padStart(2, "0")}` : "none") : "--"}</span></div>
        </div>
      </div>
      <div className="row4">
        <button className="btn small" disabled={!live} onClick={() => cmd.run(`enable ${id}`)}>Enable</button>
        <button
          className="btn small"
          disabled={!live}
          onClick={() => ask({
            title: `Free M${id}?`,
            text: <p>The torque of M{id} ({fingersOf(config, id)}) goes off: it goes limp and lets go of what it holds.</p>,
            command: `free ${id}`,
            confirm: `Free M${id}`,
            run: cmd.run,
          })}
        >
          Free
        </button>
        <button className="btn small" disabled={!live} onClick={() => cmd.run(`stop ${id}`)}>Stop</button>
        <button className="btn small soft" disabled={!live || !s} onClick={() => setMoving(true)}>Move</button>
      </div>
      <Reply cmd={cmd} />
      {moving && s && <MoveSheet s={s} run={cmd.run} onClose={() => setMoving(false)} />}
      {sheet}
    </section>
  );
}

export function Motors() {
  return (
    <div className="cols three">
      {[0, 1, 2].map((k) => <ServoCard key={k} k={k} />)}
    </div>
  );
}
