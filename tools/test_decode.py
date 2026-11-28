#!/usr/bin/env python3
"""The bridge's decoders and packing against the phone link's fixtures (hand_link.h's names and units):

  ../test/fixtures/phone.jsonl  a session of the Teensy firmware on the simulated hand
                                (../../teensy_reg/test/main, make fixture): each packet's bytes and the
                                values the rig decoded from them
  ../test/fixtures/sim.jsonl    the frames of --sim, with decode()'s values: the app's test decodes
                                them too (companion/test/fixture.test.ts)

    python3 -I test_decode.py           check both (sim.jsonl must be what --sim makes now)
    python3 -I test_decode.py --write   write sim.jsonl again
"""
import asyncio
import contextlib
import io
import json
import os
import random
import sys
import types

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURES = os.path.join(HERE, "..", "test", "fixtures")
sys.path.insert(0, HERE)
try:
    import websockets.asyncio.server  # noqa: F401
except ImportError:  # python3 -I doesn't see a user install; the decoders don't need it
    for name in ("websockets", "websockets.asyncio", "websockets.asyncio.server"):
        sys.modules[name] = types.ModuleType(name)
    sys.modules["websockets.asyncio.server"].broadcast = sys.modules["websockets.asyncio.server"].serve = None
import ble_bridge as bb  # noqa: E402

failures = []


def check(ok, what):
    if not ok:
        failures.append(what)
        print("FAIL:", what)


def frames_of(records):
    """The Bluetooth frames: the Teensy's packets without their crc, or the sim's frames."""
    return [(r, bytes.fromhex(r["frame"]) if "frame" in r else bytes.fromhex(r["hex"])[:-1])
            for r in records if r["type"] in "TVFHGME"]


def check_frames(name, records):
    frames = frames_of(records)
    check({r["type"] for r, _ in frames} >= set("TVFHGM"), f"{name}: every frame type")
    for r, f in frames:
        want = {k: v for k, v in r.items() if k not in ("type", "t", "hex", "frame")}
        check(bb.frame_len(f) == len(f), f"{name}: {r['type']} at {r.get('t')}: length {len(f)}")
        check(bb.decode(f) == want, f"{name}: {r['type']} at {r.get('t')}: {bb.decode(f)} != {want}")
    # packed as the ESP32 packs them, read back by --dump's stream cutter
    for mtu in (23, 185, 247):
        notes = bb.pack([f for _, f in frames], mtu - 3)
        dump, out = bb.Dump(), io.StringIO()
        with contextlib.redirect_stdout(out):
            for n in notes:
                dump.feed(n)
        check(all(len(n) <= mtu - 3 for n in notes), f"{name}: MTU {mtu}: a notification too long")
        check(out.getvalue().splitlines() == ["  " + bb.describe(f) for _, f in frames] and not dump.buf,
              f"{name}: MTU {mtu}: frames read back differ")
    print(f"ok: {name}: {len(frames)} frames decoded, packed and read back at MTU 23, 185, 247")


class Hub:
    def __init__(self):
        self.notes = []

    def notification(self, data):
        self.notes.append(bytes(data))


def sim_records():
    """--sim's frames (seeded): each kind at five points of its 8 s cycle, and replies to commands."""
    random.seed(1)
    hub = Hub()
    sim = bb.SimHand(hub, 517)
    frames = []
    for k in range(5):
        t = 0.7 + 1.9 * k
        frames += [sim.telemetry(t), sim.voice(t), sim.spectro(t), sim.field(t), sim.emg(t), sim.status(t)]
    with contextlib.redirect_stdout(io.StringIO()):  # its log lines
        for line in ("grab", "@period 50", "@streams 15", "@" + "x" * 120, "y" * 200):
            asyncio.run(sim.command(line + "\n"))
    frames += hub.notes  # one 'M' frame each
    return [{"type": chr(f[0]), "frame": f.hex(), **bb.decode(f)} for f in frames]


def main():
    with open(os.path.join(FIXTURES, "phone.jsonl")) as f:
        check_frames("phone.jsonl", [json.loads(line) for line in f])
    sim = sim_records()
    check_frames("--sim", sim)
    path = os.path.join(FIXTURES, "sim.jsonl")
    text = "".join(json.dumps(r, separators=(",", ":")) + "\n" for r in sim)
    if "--write" in sys.argv:
        with open(path, "w") as f:
            f.write(text)
        print(f"wrote {path}")
    else:
        with open(path) as f:
            check(f.read() == text, "sim.jsonl isn't what --sim makes now (python3 -I test_decode.py --write)")
    if failures:
        print(f"FAILED: {len(failures)} checks")
        sys.exit(1)
    print("test_decode: all passed")


if __name__ == "__main__":
    main()
