// The inputs, one segment each: voice, elbow (the magnet), EMG; and saving what was tuned.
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

// Every change acts at once; "save" keeps them. The firmware refuses to save while a servo is under
// its control (writing flash stops the interrupts), so the hand is freed first, on confirmation.
export function SaveCard() {
  const live = useLive();
  const active = useApp((s) => s.t?.servos.some((v) => v.link === 2) ?? false);
  const cmd = useCommand();
  const [sheet, ask] = useAsk();
  const saved = cmd.reply?.kind === "ok";
  return (
    <section className="card save-card">
      <div className="row">
        <Icon name="save" />
        <p className="note">Changes act at once and last until power-off. <b>Save</b> writes them to flash.</p>
      </div>
      <button
        className="btn primary block"
        disabled={!live}
        onClick={() => ask({
          title: "Save settings?",
          text: <p>Saving writes flash and needs the motors released. <b>Free the hand</b> (the fingers relax), save, then <b>Homeall</b> or <b>Enable</b> again.</p>,
          command: active ? ["free", "save"] : ["save"],
          confirm: active ? "Free the hand and save" : "Save",
          run: cmd.run,
        })}
      >
        <Icon name="save" size={20} />Save settings
      </button>
      <Reply cmd={cmd} />
      {saved && <p className="note small">Saved. Take the hand again with Homeall (Hand) or Enable (Motors).</p>}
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
