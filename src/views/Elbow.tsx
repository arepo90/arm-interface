// The elbow (the hall sensor and the magnet): the field live with the open / closed thresholds
// (drag them), the closure it maps to and the curve that maps it, and the calibration.
import { useMemo, useRef } from "react";
import { field } from "../buffers";
import { ELBOW, IN_HALL, IN_HALL_FAKE, IN_HALL_FOUND, hallClosure } from "../link";
import { useApp } from "../store";
import { Ease, LiveChart, type Line, type Scale, grid, plot, rangeOf } from "../ui/chart";
import { Icon } from "../ui/icons";
import { Param, type ParamSpec } from "../ui/Param";
import { Reply, Switch, cap, fmt, theme, useAsk, useCommand, useLive, useWidth } from "../ui/kit";
import { SaveCard } from "./Inputs";

const SPAN = 1000; // 10 s at 100 Hz

const PARAMS: ParamSpec[] = [
  { name: "hall_gamma", label: "Curve (gamma)", unit: "", min: 0.2, max: 3, step: 0.05, help: "closure = x^gamma: below 1 the hand closes early in the bend, above 1 late" },
  { name: "hall_dead", label: "Dead band", unit: "%", min: 0, max: 30, step: 1, help: "at each end: fully open / fully closed before the thresholds" },
];

function FieldChart({ run }: { run: (line: string) => void }) {
  const open = useApp((s) => s.settings.hall_open);
  const closed = useApp((s) => s.settings.hall_closed);
  const live = useLive();
  const ease = useRef(new Ease());
  const lines: Line[] = live ? [
    { key: "closed", label: "closed", value: closed, min: 0, max: 300, digits: 1, commit: (v) => run(`set hall_closed ${v}`) },
    { key: "open", label: "open", value: open, min: 0, max: 300, digits: 2, commit: (v) => run(`set hall_open ${v}`) },
  ] : [];
  const draw = (g: CanvasRenderingContext2D, w: number, h: number, frozen: Scale | null): Scale => {
    const c = theme();
    let mn = 0;
    let mx = 2;
    for (let k = 0; k < 4; k++) {
      const [a, b] = rangeOf(field, k, SPAN);
      mn = Math.min(mn, a);
      mx = Math.max(mx, b);
    }
    mx = Math.max(mx, closed ?? 0, open ?? 0);
    const [lo, hi] = frozen ? [frozen.lo, frozen.hi] : ease.current.to(mn < 0 ? mn * 1.15 - 0.3 : 0, mx * 1.12 + 0.5);
    const s: Scale = { lo, hi, top: 6, bottom: h - 4 };
    grid(g, s, 0, w, 0);
    const y = (v: number) => s.bottom - ((v - s.lo) / (s.hi - s.lo)) * (s.bottom - s.top);
    const lag = field.lag();
    g.lineJoin = "round";
    for (const [k, col, width] of [[0, c.x, 1.5], [1, c.y, 1.5], [2, c.z, 1.5], [3, c.fg, 2.25]] as const) {
      g.strokeStyle = col;
      g.lineWidth = width;
      plot(g, field, k, SPAN, 0, w, y, lag);
    }
    return s;
  };
  return (
    <>
      <LiveChart height={230} draw={draw} lines={lines} label="Magnetic field X, Y, Z and |B|, last 10 s" />
      <div className="axis-row"><span>−10 s</span><span>now</span></div>
      <div className="legend">
        <span style={{ color: "var(--x)" }}><i />X</span>
        <span style={{ color: "var(--y)" }}><i />Y</span>
        <span style={{ color: "var(--z)" }}><i />Z</span>
        <span style={{ color: "var(--fg)" }}><i style={{ height: 4 }} />|B|</span>
        <span><i className="dash" style={{ background: "repeating-linear-gradient(to right, var(--accent) 0 4px, transparent 4px 7px)" }} />thresholds: drag the pills</span>
      </div>
    </>
  );
}

function Gauge({ pct }: { pct: number | null }) {
  const r = 46;
  const sweep = 240;
  const arc = (2 * Math.PI * r * sweep) / 360;
  const f = pct === null ? 0 : Math.min(Math.max(pct, 0), 100) / 100;
  return (
    <svg className="gauge" width="120" height="104" viewBox="0 0 120 104" role="img" aria-label={`Closure ${pct ?? "unknown"} %`}>
      <g transform="rotate(150 60 58)">
        <circle cx="60" cy="58" r={r} fill="none" strokeWidth="9" strokeLinecap="round" className="g-bg" strokeDasharray={`${arc} 999`} />
        {f > 0 && <circle cx="60" cy="58" r={r} fill="none" strokeWidth="9" strokeLinecap="round" className="g-fg"
          strokeDasharray={`${arc * f} 999`} style={{ transition: "stroke-dasharray 0.15s linear" }} />}
      </g>
      <text x="60" y="62" textAnchor="middle" className="g-val">{pct === null ? "--" : `${pct}%`}</text>
      <text x="60" y="80" textAnchor="middle" className="g-sub">CLOSURE</text>
    </svg>
  );
}

// closure against |B| with the dead bands, and where the arm is now.
function Curve() {
  const s = useApp((st) => st.settings);
  const b = useApp((st) => st.t?.field);
  const closure = useApp((st) => st.t?.closure ?? null);
  const open = s.hall_open;
  const closed = s.hall_closed;
  const dead = (s.hall_dead ?? 5) / 100;
  const gamma = s.hall_gamma ?? 1;
  const box = useRef<HTMLDivElement>(null);
  const W = useWidth(box) || 300;
  const H = 110;
  const max = Math.max((closed ?? 20) * 1.15, (b ?? 0) * 1.05, 1);
  const x = (v: number) => (v / max) * W;
  const y = (c: number) => H - c * (H - 8) - 4;
  const path = useMemo(() => {
    if (open === undefined || closed === undefined) return "";
    const pts: string[] = [];
    for (let i = 0; i <= 120; i++) {
      const v = (i / 120) * max;
      pts.push(`${x(v).toFixed(1)},${y(hallClosure(v, open, closed, dead, gamma)).toFixed(1)}`);
    }
    return `M${pts.join("L")}`;
  }, [open, closed, dead, gamma, max, W]);
  if (open === undefined || closed === undefined) return <p className="note" ref={box}>Waiting for hall_open and hall_closed…</p>;
  const span = closed - open;
  return (
    <div ref={box}>
    <svg className="curve" viewBox={`0 0 ${W} ${H + 16}`} role="img" aria-label="Closure against the field">
      <line x1={0} x2={W} y1={y(0)} y2={y(0)} className="c-grid" />
      <line x1={0} x2={W} y1={y(1)} y2={y(1)} className="c-grid" />
      <rect x={x(open)} width={Math.max(0, x(open + dead * span) - x(open))} y={y(1)} height={y(0) - y(1)} className="c-dead" />
      <rect x={x(closed - dead * span)} width={Math.max(0, x(closed) - x(closed - dead * span))} y={y(1)} height={y(0) - y(1)} className="c-dead" />
      <path d={path} className="c-line" />
      {b !== undefined && closure !== null && <circle cx={x(b)} cy={y(closure / 100)} r={5} className="c-dot" />}
      <text x={x(open)} y={H + 14} textAnchor="start">open {open.toFixed(1)}</text>
      <text x={x(closed)} y={H + 14} textAnchor="end">closed {closed.toFixed(1)} mT</text>
    </svg>
    </div>
  );
}

export function Elbow() {
  const t = useApp((s) => s.t);
  const stale = useApp((s) => s.stale);
  const live = useLive();
  const cmd = useCommand();
  const [sheet, ask] = useAsk();
  const on = !!t && (t.inputs & IN_HALL) !== 0;
  const found = !!t && (t.inputs & IN_HALL_FOUND) !== 0;
  const fake = !!t && (t.inputs & IN_HALL_FAKE) !== 0;
  const calibrate = (which: "open" | "closed") => ask({
    title: which === "open" ? "Set the open field?" : "Set the closed field?",
    text: (
      <>
        <p><b>{which === "open" ? "Straighten the arm fully" : "Bend the elbow fully"}</b> and hold it still, then set.</p>
        <p>The field now ({fmt(t?.field, 2)} mT) becomes <b>hall_{which}</b>: the hand {which === "open" ? "opens fully" : "closes fully"} there. The elbow then waits for the arm straight before it follows again.</p>
      </>
    ),
    command: `hall ${which}`,
    confirm: which === "open" ? "Arm straight: set open" : "Arm bent: set closed",
    run: cmd.run,
  });
  return (
    <div className="cols two">
      <div className="stack">
        <section className={`card${stale ? " stale" : ""}`}>
          <div className="gauge-row live">
            <Gauge pct={t?.closure ?? null} />
            <div>
              <div className="label">Elbow</div>
              <div className="elbow-state">{t ? cap(ELBOW[t.elbow]) : "--"}</div>
              <div className="note num">|B| <b style={{ color: "var(--fg)" }}>{fmt(t?.field, 2)}</b> mT{fake && " · fake closure (hall fake)"}</div>
              <div className="note small">{!t ? "" : !on ? "the elbow input is off" : found ? "sensor found" : "no sensor"}</div>
            </div>
          </div>
          <div className="status-row" style={{ marginTop: 6 }}>
            <Switch label="Elbow input" on={on} disabled={!live || !t} onChange={(v) => cmd.run(`hall ${v ? "on" : "off"}`)} />
          </div>
        </section>
        <section className="card">
          <div className="card-head"><h2>Field</h2><span className="grow" /><span className="label">mT · 100 Hz</span></div>
          <FieldChart run={cmd.run} />
          <Reply cmd={cmd} />
        </section>
      </div>
      <div className="stack">
        <section className="card">
          <div className="card-head"><h2>Mapping</h2><span className="grow" /><span className="label">closure from |B|</span></div>
          <Curve />
          <div className="params" style={{ marginTop: 10 }}>
            {PARAMS.map((p) => <Param key={p.name} p={p} run={cmd.run} err={cmd.reply?.kind === "err"} />)}
          </div>
        </section>
        <section className="card">
          <div className="card-head"><h2>Calibrate</h2><span className="grow" /><span className="label">the field where it is now</span></div>
          <div className="row2">
            <button className="btn" disabled={!live || !found} onClick={() => calibrate("open")}><Icon name="open" size={20} />Set open</button>
            <button className="btn" disabled={!live || !found} onClick={() => calibrate("closed")}><Icon name="close" size={20} />Set closed</button>
          </div>
          <p className="note small" style={{ marginTop: 8 }}>Or drag the thresholds on the chart.</p>
        </section>
        <SaveCard />
      </div>
      {sheet}
    </div>
  );
}
