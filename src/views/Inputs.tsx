// The inputs, one segment each: voice, elbow (the magnet), EMG; and, at the bottom of each, Reset
// and Save.
import { DEFAULTS } from "../link";
import { show, useApp, type InputView } from "../store";
import { Icon } from "../ui/icons";
import { Reply, Segmented, useAsk, useCommand, useLive } from "../ui/kit";
import { Elbow } from "./Elbow";
import { Emg } from "./Emg";
import { Voice } from "./Voice";

const SEGMENTS: { value: InputView; label: string; icon: string }[] = [
  { value: "voice", label: "Voice", icon: "voice" },
  { value: "elbow", label: "Elbow", icon: "elbow" },
  { value: "emg", label: "EMG", icon: "emg" },
];

const same = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) <= 1e-4 * Math.max(1, Math.abs(b));
const withUnit = (v: number | undefined, unit: string) => (v === undefined ? "?" : `${Number(v.toPrecision(4))}${unit ? ` ${unit}` : ""}`);

// Reset sets this input's settings (names) back to the firmware's built-in values, live (not saved),
// after a list of what changes; it is off when they are there already. Every change acts at once;
// "save" keeps them. The firmware refuses to save while a servo is under its control (writing flash
// stops the interrupts), so the hand is freed first, on confirmation.
export function SaveCard({ names }: { names: string[] }) {
  const live = useLive();
  const active = useApp((s) => s.t?.servos.some((v) => v.link === 2) ?? false);
  const settings = useApp((s) => s.settings);
  const cmd = useCommand();
  const [sheet, ask] = useAsk();
  const changes = names.filter((n) => !same(settings[n], DEFAULTS[n][0]));
  return (
    <section className="card save-card">
      <div className="row2">
        <button
          className="btn"
          disabled={!live || changes.length === 0}
          onClick={() => ask({
            title: "Reset to the defaults?",
            text: (
              <>
                <dl className="kv changes">
                  {changes.map((n) => (
                    <div key={n}>
                      <dt><code>{n}</code></dt>
                      <dd><span className="muted">{withUnit(settings[n], "")} →</span> {withUnit(DEFAULTS[n][0], DEFAULTS[n][1])}</dd>
                    </div>
                  ))}
                </dl>
                <p>The firmware's built-in values. They act at once; <b>Save</b> keeps them.</p>
              </>
            ),
            command: changes.map((n) => `set ${n} ${DEFAULTS[n][0]}`),
            confirm: "Reset",
            run: cmd.run,
          })}
        >
          <Icon name="reset" size={20} />Reset
        </button>
        <button
          className="btn primary"
          disabled={!live}
          onClick={() => ask({
            title: "Save settings?",
            text: <p>Saving writes flash and needs the motors released. <b>Free the hand</b> (the fingers relax), save, then <b>Homeall</b> or <b>Enable</b> again.</p>,
            command: active ? ["free", "save"] : ["save"],
            confirm: active ? "Free the hand and save" : "Save",
            run: cmd.run,
          })}
        >
          <Icon name="save" size={20} />Save
        </button>
      </div>
      <Reply cmd={cmd} />
      {sheet}
    </section>
  );
}

export function Inputs() {
  const view = useApp((s) => s.view) as InputView;
  return (
    <>
      <div className="seg-wrap">
        <Segmented label="Input" value={view} options={SEGMENTS} onChange={(v) => show(v)} />
      </div>
      {view === "voice" ? <Voice /> : view === "elbow" ? <Elbow /> : <Emg />}
    </>
  );
}
