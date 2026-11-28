// EMG: the signal raw and smoothed with the relax and clench lines (drag them, or set them from the
// signal), the clenches reported, and the detector's timing. It acts as a button: a clench toggles
// open / grasp.
import { useRef } from "react";
import { clenches, emg, emgRecent } from "../buffers";
import { IN_EMG, emgLines, emgRange } from "../link";
import { useApp } from "../store";
import { Ease, LiveChart, type Line, type Scale, grid, plot, rangeOf } from "../ui/chart";
import { Icon } from "../ui/icons";
import { Param, type ParamSpec } from "../ui/Param";
import { Reply, Switch, cap, fmt, theme, useCommand, useLive } from "../ui/kit";
import { SaveCard } from "./Inputs";

const SPAN = 5000; // 10 s at 500 Hz
const TIGHT = { padding: "0 10px" }; // "Set clenched" on one line on a 390 px phone

const PARAMS: ParamSpec[] = [
  { name: "emg_env_tau", label: "Smoothing", unit: "ms", min: 5, max: 500, step: 5 },
  { name: "emg_hold", label: "Hold", unit: "ms", min: 0, max: 500, step: 5 },
  { name: "emg_refractory", label: "Min. gap", unit: "ms", min: 100, max: 5000, step: 50 },
];

// Vertical marks where the firmware reported a clench.
function marks(g: CanvasRenderingContext2D, w: number, top: number, bottom: number, lag: number) {
  const c = theme();
  g.strokeStyle = c.accent;
  g.fillStyle = c.accent;
  g.lineWidth = 2;
  for (const m of clenches) {
    const x = w - (emg.total - 1 - m - lag) * (w / SPAN);
    if (x < 0 || x > w) continue;
    g.beginPath();
    g.moveTo(x, top);
    g.lineTo(x, bottom);
    g.stroke();
    g.beginPath();
    g.arc(x, top + 4, 4, 0, Math.PI * 2);
    g.fill();
  }
}

// The raw and smoothed signal with the lines (0: not set, not shown); the range follows the
// signal and the lines.
function SignalChart({ run }: { run: (line: string) => void }) {
  const relax = useApp((s) => s.settings.emg_relax) || undefined;
  const clench = useApp((s) => s.settings.emg_clench) || undefined;
  const live = useLive();
  const ease = useRef(new Ease());
  const r = emgRange(relax ?? 0, clench ?? 0);
  const lines: Line[] = live ? [
    { key: "clench", label: "clench", value: clench, min: r.clench[0], max: r.clench[1], digits: 0, commit: (v) => run(`set emg_clench ${v}`) },
    { key: "relax", label: "relax", value: relax, min: r.relax[0], max: r.relax[1], digits: 0, commit: (v) => run(`set emg_relax ${v}`) },
  ] : [];
  const draw = (g: CanvasRenderingContext2D, w: number, h: number, frozen: Scale | null): Scale => {
    const c = theme();
    let [mn, mx] = emg.count ? rangeOf(emg, 0, SPAN) : [Infinity, -Infinity];
    for (const v of [relax, clench]) {
      if (v === undefined) continue;
      mn = Math.min(mn, v);
      mx = Math.max(mx, v);
    }
    const pad = Math.max((mx - mn) * 0.1, 40);
    const [lo, hi] = frozen ? [frozen.lo, frozen.hi] : mn > mx ? [0, 4095] : ease.current.to(Math.max(0, mn - pad), Math.min(4095, mx + pad));
    const s: Scale = { lo, hi, top: 6, bottom: h - 4 };
    grid(g, s, 0, w);
    const y = (v: number) => s.bottom - ((v - s.lo) / (s.hi - s.lo)) * (s.bottom - s.top);
    const lag = emg.lag();
    g.lineJoin = "round";
    g.strokeStyle = c.raw;
    g.lineWidth = 1;
    plot(g, emg, 0, SPAN, 0, w, y, lag);
    g.strokeStyle = c.env;
    g.lineWidth = 2.25;
    plot(g, emg, 1, SPAN, 0, w, y, lag);
    marks(g, w, 0, h, lag);
    return s;
  };
  return (
    <>
      <LiveChart height={230} draw={draw} lines={lines} label="EMG raw and smoothed with the relax and clench lines, last 10 s" />
      <div className="axis-row"><span>−10 s</span><span>now</span></div>
      <div className="legend">
        <span style={{ color: "var(--raw)" }}><i />raw</span>
        <span style={{ color: "var(--env)" }}><i style={{ height: 4 }} />smoothed</span>
        <span><i className="dash" style={{ background: "repeating-linear-gradient(to right, var(--accent) 0 4px, transparent 4px 7px)" }} />thresholds</span>
        <span><i className="mark" />clench</span>
      </div>
    </>
  );
}

export function Emg() {
  const t = useApp((s) => s.t);
  const stale = useApp((s) => s.stale);
  const relax = useApp((s) => s.settings.emg_relax);
  const clench = useApp((s) => s.settings.emg_clench);
  const live = useLive();
  const cmd = useCommand();
  const seen = useRef<{ rest: number | null; peak: number | null }>({ rest: null, peak: null });
  const on = !!t && (t.inputs & IN_EMG) !== 0;
  const state = !t || relax === undefined || clench === undefined ? "--"
    : !(clench > relax) ? "not calibrated" : t.emg > clench ? "clenched" : t.emg < relax ? "relaxed" : "between";
  // Set relaxed: the mean of the last second; Set clenched: its peak. The lines follow from them.
  const record = (which: "rest" | "peak") => {
    const r = emgRecent();
    if (!r) return;
    seen.current[which] = which === "rest" ? r[0] : r[1];
    const l = emgLines(seen.current.rest, seen.current.peak);
    if (l.relax !== undefined) cmd.run(`set emg_relax ${l.relax}`);
    if (l.clench !== undefined) cmd.run(`set emg_clench ${l.clench}`);
  };
  return (
    <div className="cols two">
      <div className="stack">
        <section className={`card${stale ? " stale" : ""}`}>
          <div className="live">
            <div className="label">EMG</div>
            <div className="elbow-state">{cap(state)}</div>
            <div className="note num">level <b style={{ color: "var(--fg)" }}>{fmt(t?.emg)}</b> counts</div>
          </div>
          <div className="status-row" style={{ marginTop: 10 }}>
            <Switch label="EMG input" on={on} disabled={!live || !t} onChange={(v) => cmd.run(`emg ${v ? "on" : "off"}`)} />
          </div>
        </section>
        <section className="card">
          <div className="card-head"><h2>Signal</h2><span className="grow" /><span className="label">counts · 500 Hz</span></div>
          <SignalChart run={cmd.run} />
          <Reply cmd={cmd} />
        </section>
      </div>
      <div className="stack">
        <section className="card">
          <div className="card-head"><h2>Calibrate</h2></div>
          <div className="row2">
            <button className="btn" style={TIGHT} disabled={!live} onClick={() => record("rest")}><Icon name="open" size={20} />Set relaxed</button>
            <button className="btn" style={TIGHT} disabled={!live} onClick={() => record("peak")}><Icon name="close" size={20} />Set clenched</button>
          </div>
        </section>
        <section className="card">
          <div className="card-head"><h2>Detector</h2></div>
          <div className="params">
            {PARAMS.map((p) => <Param key={p.name} p={p} run={cmd.run} err={cmd.reply?.kind === "err"} />)}
          </div>
        </section>
        <SaveCard names={["emg_clench", "emg_relax", "emg_env_tau", "emg_hold", "emg_refractory"]} />
      </div>
    </div>
  );
}
