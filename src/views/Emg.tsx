// EMG: the raw signal, the clench detector's envelope against its threshold, the clenches it
// reported, and its parameters. It acts as a button: a clench toggles open / grasp.
import { useRef } from "react";
import { clenches, emg } from "../buffers";
import { IN_EMG } from "../link";
import { useApp } from "../store";
import { Ease, LiveChart, type Scale, grid, plot, rangeOf } from "../ui/chart";
import { Icon } from "../ui/icons";
import { Param, type ParamSpec } from "../ui/Param";
import { Reply, Switch, fmt, theme, useCommand, useLive } from "../ui/kit";
import { SaveCard } from "./Inputs";

const SPAN = 5000; // 10 s at 500 Hz

const PARAMS: ParamSpec[] = [
  { name: "emg_ratio", label: "Ratio", unit: "× rest", min: 1.2, max: 10, step: 0.1, help: "the envelope must pass this times its resting level…" },
  { name: "emg_min", label: "Minimum rise", unit: "counts", min: 0, max: 400, step: 1, help: "…and be at least this far above it" },
  { name: "emg_hold", label: "Hold", unit: "ms", min: 0, max: 200, step: 5, help: "above the threshold this long" },
  { name: "emg_rise", label: "Rise", unit: "ms", min: 0, max: 1000, step: 10, help: "from halfway, within this time: a sudden clench (0: any)" },
  { name: "emg_refractory", label: "Refractory", unit: "ms", min: 100, max: 3000, step: 50, help: "no new clench this soon after one" },
  { name: "emg_env_tau", label: "Envelope smoothing", unit: "ms", min: 5, max: 200, step: 5, help: "of the rectified signal" },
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

function RawChart() {
  const ease = useRef(new Ease());
  const draw = (g: CanvasRenderingContext2D, w: number, h: number): Scale => {
    const c = theme();
    const [a, b] = rangeOf(emg, 0, SPAN);
    const pad = Math.max((b - a) * 0.08, 10);
    const [lo, hi] = ease.current.to(Math.max(0, a - pad), Math.min(4095, b + pad));
    const s: Scale = { lo, hi: Math.max(hi, lo + 20), top: 4, bottom: h - 4 };
    grid(g, s, 0, w);
    const lag = emg.lag();
    g.strokeStyle = c.raw;
    g.lineWidth = 1;
    plot(g, emg, 0, SPAN, 0, w, (v) => s.bottom - ((v - s.lo) / (s.hi - s.lo)) * (s.bottom - s.top), lag);
    marks(g, w, 0, h, lag);
    return s;
  };
  return <LiveChart height={150} draw={draw} label="EMG raw signal, last 10 s" />;
}

function EnvChart() {
  const ease = useRef(new Ease());
  const draw = (g: CanvasRenderingContext2D, w: number, h: number): Scale => {
    const c = theme();
    const [, e] = rangeOf(emg, 1, SPAN);
    const [, t] = rangeOf(emg, 2, SPAN);
    const [, hi] = ease.current.to(0, Math.max(e, t, 10) * 1.2);
    const s: Scale = { lo: 0, hi, top: 4, bottom: h - 4 };
    grid(g, s, 0, w);
    const y = (v: number) => s.bottom - (v / s.hi) * (s.bottom - s.top);
    const lag = emg.lag();
    g.lineJoin = "round";
    g.strokeStyle = c.fg;
    g.lineWidth = 1.5;
    g.setLineDash([5, 4]);
    plot(g, emg, 2, SPAN, 0, w, y, lag);
    g.setLineDash([]);
    g.strokeStyle = c.env;
    g.lineWidth = 2;
    plot(g, emg, 1, SPAN, 0, w, y, lag);
    marks(g, w, 0, h, lag);
    return s;
  };
  return <LiveChart height={120} draw={draw} label="EMG envelope and threshold, last 10 s" />;
}

export function Emg() {
  const t = useApp((s) => s.t);
  const stale = useApp((s) => s.stale);
  const live = useLive();
  const cmd = useCommand();
  const on = !!t && (t.inputs & IN_EMG) !== 0;
  return (
    <div className="cols two">
      <div className="stack">
        <div className="callout">
          <Icon name="info" size={18} />
          <span>EMG toggles <b>open / grasp</b> on a sudden clench. Priority: <b>voice &gt; EMG &gt; magnet</b>. The sensor is <b>not connected yet</b> (pin 14).</span>
        </div>
        <section className={`card${stale ? " stale" : ""}`}>
          <div className="status-row">
            <Switch label="EMG input" on={on} disabled={!live || !t} onChange={(v) => cmd.run(`emg ${v ? "on" : "off"}`)} />
            <span className="grow" />
            <div className="live num" style={{ textAlign: "right" }}>
              <div className="label">envelope / threshold</div>
              <b>{fmt(t?.emg)}</b> <span className="muted">/ {fmt(t?.emgThr)} counts</span>
            </div>
          </div>
          {!on && t && <p className="note small">Off: clenches are neither acted on nor reported (the signal still shows).</p>}
          <Reply cmd={cmd} />
        </section>
        <section className="card">
          <div className="card-head"><h2>Signal</h2><span className="grow" /><span className="label">500 Hz, ADC counts</span></div>
          <RawChart />
          <div className="card-head" style={{ margin: "14px 0 8px" }}><h3>Envelope</h3></div>
          <EnvChart />
          <div className="axis-row"><span>−10 s</span><span>now</span></div>
          <div className="legend">
            <span style={{ color: "var(--raw)" }}><i />raw</span>
            <span style={{ color: "var(--env)" }}><i />envelope</span>
            <span><i className="dash" />threshold</span>
            <span><i className="mark" />clench</span>
          </div>
        </section>
      </div>
      <div className="stack">
        <section className="card">
          <div className="card-head"><h2>Clench detector</h2></div>
          <div className="params">
            {PARAMS.map((p) => <Param key={p.name} p={p} run={cmd.run} err={cmd.reply?.kind === "err"} />)}
          </div>
        </section>
        <SaveCard />
      </div>
    </div>
  );
}
