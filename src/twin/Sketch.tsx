// The twin without WebGL: each servo's first finger from the side, measured (solid) and target
// (dashed), as bent lines.
import { useMemo, useRef } from "react";
import { useRaf } from "../ui/kit";
import type { FingerConfig, HandConfig } from "./config";
import { jointAngles, servoFrame, torqueRgb } from "./servos";

const SCALE = 900; // px per m

function points(f: FingerConfig, closure: number, x0: number, y0: number): string {
  const a = jointAngles(f, closure);
  let x = x0;
  let y = y0;
  let ang = 0;
  const out = [`${x.toFixed(1)},${y.toFixed(1)}`];
  f.joints.forEach((j, k) => {
    ang += a[k];
    x += Math.sin(ang) * j.length * SCALE;
    y -= Math.cos(ang) * j.length * SCALE;
    out.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  });
  return out.join(" ");
}

export function Sketch({ config }: { config: HandConfig }) {
  const fingers = useMemo(() => {
    const seen = new Set<number>();
    return config.fingers.filter((f) => !seen.has(f.servo) && seen.add(f.servo));
  }, [config]);
  const real = useRef<(SVGPolylineElement | null)[]>([]);
  const ghost = useRef<(SVGPolylineElement | null)[]>([]);
  const tips = useRef<(SVGCircleElement | null)[]>([]);
  const w = 100 * fingers.length;

  useRaf(() => {
    fingers.forEach((f, n) => {
      const s = servoFrame(config, f.servo);
      const x0 = 30 + n * 100;
      real.current[n]?.setAttribute("points", points(f, s.closure, x0, 150));
      ghost.current[n]?.setAttribute("points", points(f, s.target, x0, 150));
      const pts = points(f, s.closure, x0, 150).split(" ").pop()!.split(",");
      const tip = tips.current[n];
      if (tip) {
        tip.setAttribute("cx", pts[0]);
        tip.setAttribute("cy", pts[1]);
        const [r, g, b] = torqueRgb(s.object, config.colors.fingertipMaxNm);
        tip.setAttribute("fill", `rgb(${r * 255},${g * 255},${b * 255})`);
      }
    });
  });

  return (
    <div className="twin sketch">
      <svg viewBox={`0 0 ${w} 170`} role="img" aria-label="Fingers from the side">
        {fingers.map((f, n) => (
          <g key={f.name}>
            <line x1={10 + n * 100} x2={50 + n * 100} y1={152} y2={152} className="sk-base" />
            <polyline ref={(e) => { ghost.current[n] = e; }} className="sk-ghost" />
            <polyline ref={(e) => { real.current[n] = e; }} className="sk-real" />
            <circle ref={(e) => { tips.current[n] = e; }} r={6} />
            <text x={30 + n * 100} y={168} textAnchor="middle" className="sk-label">M{f.servo}</text>
          </g>
        ))}
      </svg>
      <p className="note">3D view unavailable here (no WebGL): fingers from the side.</p>
    </div>
  );
}
