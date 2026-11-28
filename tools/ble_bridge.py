#!/usr/bin/env python3
"""Bluetooth LE <-> WebSocket bridge for the companion app, so a browser without Web Bluetooth
(Firefox on the laptop) reaches the hand's phone link; and a simulated hand to test the app.

    python3 ble_bridge.py                     the ESP32 named Brazo (Nordic UART service), ws://127.0.0.1:8766
    python3 ble_bridge.py --address XX:XX:XX:XX:XX:XX
    python3 ble_bridge.py --sim [--mtu 23]    no Bluetooth: a fake hand (notifications packed for that MTU)
    python3 ble_bridge.py --dump              also print each frame, decoded (works with --sim too)

The link: ../../teensy_reg/src/hand_link.h. WebSocket messages:
  bridge -> app  binary: the bytes of one notification, unchanged ('T' 'V' 'F' 'H' 'G' 'M' 'E' frames;
                 one may hold several frames or part of one: the app reads them as a stream)
                 text: the bridge's state, JSON, on change and to each new client:
                 {"bridge":"ble","state":"scanning|connecting|connected|disconnected",
                  "name":...,"address":...,"mtu":...}
  app -> bridge  text: command lines ('\\n' added if missing), written to the hand as they are;
                 lines starting with '@' are the ESP32's (@period <ms>, @streams <bits>)
It reconnects by itself (with a back-off). Only pages from this machine (or from the host name the
bridge was reached by) may connect, like ../../teensy/scripts/bridge.py. Needs bleak and websockets >= 14.
"""
import argparse
import asyncio
import datetime
import json
import math
import os
import random
import signal
import struct
import subprocess
import time
from urllib.parse import urlsplit

from websockets.asyncio.server import broadcast, serve

NUS = "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
RX = "6e400002-b5a3-f393-e0a9-e50e24dcca9e"  # the app writes
TX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e"  # the ESP32 notifies

# hand_link.h
VERSION = 1
TELEMETRY, VOICE, SPECTRO, FIELD, EMG, STATUS, TEXT_MAX = 97, 26, 81, 31, 45, 12, 100
BANDS, F_FRAMES, H_SAMPLES, G_SAMPLES = 40, 2, 5, 20
ST_VOICE, ST_SPECTRO, ST_FIELD, ST_EMG = 1, 2, 4, 8
SIZES = {"T": 2 + TELEMETRY, "V": 1 + VOICE, "F": 1 + SPECTRO, "H": 1 + FIELD, "G": 1 + EMG, "E": 2 + STATUS}
ACTIONS = ["no power", "homing", "closing", "opening", "gripping", "check hand", "holding", "open", "motors off"]
ELBOW = ["off", "no sensor", "uncalibrated", "following", "paused", "bend it", "straighten", "held"]
LINE_MAX = 159
ATT_VALUE_MAX = 512  # an attribute value's longest write, whatever the MTU
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1", "[::1]"}
APP_ORIGINS = {"https://arm-interface.arepo90.workers.dev"}  # the deployed app (--origin adds more)
LAST_ADDRESS = os.path.expanduser("~/.cache/brazo-ble-bridge-address")  # the last ESP32 connected


def say(text):
    print(f"{datetime.datetime.now():%H:%M:%S} {text}", flush=True)


def frame_len(buf):
    """Length of the frame at the start of buf from its type: 0 if more bytes are needed, -1 unknown."""
    if not buf:
        return 0
    t = chr(buf[0])
    if t == "M":
        return 2 + buf[1] if len(buf) >= 2 else 0
    return SIZES.get(t, -1)


def pack(frames, cap):
    """Frames -> notifications, as the ESP32 packs them: whole frames while they fit, a longer one split."""
    notes, buf = [], b""
    for f in frames:
        if len(f) <= cap:
            if len(buf) + len(f) > cap:
                notes.append(buf)
                buf = b""
            buf += f
        else:
            if buf:
                notes.append(buf)
            while len(f) > cap:
                notes.append(f[:cap])
                f = f[cap:]
            buf = f
    if buf:
        notes.append(buf)
    return notes


T_FIELDS = "ms action elbow inputs closure field battery load emg emg_thr grip grip_max heard heard_n".split()
S_FIELDS = "id link mode flags deg ref limit ma ref_ma duty torque object grip volts temp alarm".split()
V_FIELDS = "run awake level peak noise threshold".split()
E_FIELDS = "flags queued bad frames ms mtu".split()


def decode(f):
    """One frame -> its fields under hand_link.h's names, in its units (integers); None: not a frame type."""
    t, p = chr(f[0]), f[1:]
    if t == "T":
        d = {"version": p[0], **dict(zip(T_FIELDS, struct.unpack_from("<IBBBBHBBHHHHBB", p, 1)))}
        d["servos"] = [dict(zip(S_FIELDS, struct.unpack_from("<BBbBhhhhhhhhhBBB", p, 23 + 25 * i))) for i in range(3)]
        return d
    if t == "V":
        return {**dict(zip(V_FIELDS, struct.unpack_from("<BBbbbB", p))), "probs": list(p[6:6 + 20])}
    if t == "F":
        return {"n": p[0], "bands": list(p[1:1 + F_FRAMES * BANDS])}
    if t == "H":
        return {"n": p[0], "xyz": list(struct.unpack_from(f"<{3 * H_SAMPLES}h", p, 1))}
    if t == "G":
        env, thr, *raw = struct.unpack_from(f"<HH{G_SAMPLES}H", p, 1)
        return {"n": p[0], "env": env, "threshold": thr, "raw": raw}
    if t == "M":
        return {"n": p[0], "text": bytes(p[1:1 + p[0]]).decode(errors="replace")}
    if t == "E":
        return {"version": p[0], **dict(zip(E_FIELDS, struct.unpack_from("<BBHHIH", p, 1)))}
    return None


def describe(f):
    """One frame as a compact line, for --dump."""
    t, d = chr(f[0]), decode(f)
    if t == "T":
        ms, act, elbow, inputs, closure, field, bat, load, emg, thr, grip, gmax, heard, heard_n = (d[k] for k in T_FIELDS)
        line = (f"T {ms / 1000:.2f}s {ACTIONS[act] if act < len(ACTIONS) else act} elbow={ELBOW[elbow] if elbow < len(ELBOW) else elbow}"
                f" in=0x{inputs:02x} closure={'-' if closure == 255 else closure}% B={field / 100:.2f}mT"
                f" bat={'-' if bat == 255 else bat}% load={load}% emg={emg}/{thr} grip={grip}/{gmax}"
                f" heard={'-' if heard == 255 else heard}/{heard_n}")
        for s in d["servos"]:
            sid, link, mode, flags, deg, ref, lim, ma, rma, duty, torque, obj, sgrip, volts, temp, alarm = s.values()
            line += (f" | M{sid} l{link} m{mode} f{flags:02x} {deg / 10:.1f}/{ref / 10:.1f}deg {ma}mA {duty / 10:.0f}%"
                     f" {torque}mNm {volts / 10:.1f}V {temp}C" + (f" alarm {alarm:02x}" if alarm else ""))
        return line
    if t == "V":
        run, awake, level, peak, noise, thr = (d[k] for k in V_FIELDS)
        probs = d["probs"]
        best = max(range(20), key=lambda k: probs[k])
        return (f"V run={run} awake={awake} level={level} peak={peak} noise={noise}dBFS thr={thr}%"
                f" top={best}:{probs[best] / 255:.2f}")
    if t == "F":
        bands = d["bands"][:BANDS]
        top = max(range(BANDS), key=lambda k: bands[k])
        return f"F n={d['n']} frames={F_FRAMES} loudest band {top} {bands[top] / 2 - 100:.1f}dB"
    if t == "H":
        x, y, z = d["xyz"][:3]
        return f"H n={d['n']} x={x / 100:.2f} y={y / 100:.2f} z={z / 100:.2f}mT (+{H_SAMPLES - 1} more)"
    if t == "G":
        env, thr, raw = d["env"], d["threshold"], d["raw"]
        return f"G n={d['n']} env={env} thr={thr} raw {min(raw)}..{max(raw)}" + (" CLENCH" if env > thr else "")
    if t == "M":
        return f"M {d['text']!r}"
    if t == "E":
        flags, queued, bad, shown, ms, mtu = (d[k] for k in E_FIELDS)
        return f"E teensy={flags & 1} queued={queued} bad={bad} frames={shown} up={ms / 1000:.1f}s mtu={mtu}"
    return f"? {bytes(f).hex()}"


class Dump:
    """Cuts the notifications' byte stream into frames and prints them."""

    def __init__(self):
        self.buf = b""

    def feed(self, data):
        self.buf += data
        while (n := frame_len(self.buf)) > 0 and len(self.buf) >= n:
            print("  " + describe(self.buf[:n]), flush=True)
            self.buf = self.buf[n:]
        if n < 0:
            print(f"  ? unknown frame type 0x{self.buf[0]:02x}, dropping {len(self.buf)} bytes", flush=True)
            self.buf = b""


class Hub:
    """The WebSocket clients and the bridge's state."""

    def __init__(self, dump):
        self.clients = set()
        self.dump = Dump() if dump else None
        self.state = {"bridge": "ble", "state": "disconnected", "name": None, "address": None, "mtu": None}

    def set_state(self, **changes):
        new = {**self.state, **changes}
        if new != self.state:
            self.state = new
            say(f"state: {new['state']} {new['name'] or ''} {new['address'] or ''}"
                f"{' MTU %s' % new['mtu'] if new['mtu'] else ''}")
            broadcast(self.clients, json.dumps(new))

    def notification(self, data):
        broadcast(self.clients, bytes(data))
        if self.dump:
            self.dump.feed(bytes(data))


class BleLink:
    """The ESP32 over Bluetooth: finds it, connects, relays, reconnects."""

    def __init__(self, hub, name, address):
        self.hub, self.name, self.address = hub, name, address
        self.client = None
        self.write_lock = asyncio.Lock()

    async def find(self, BleakScanner):
        if self.address:
            return await BleakScanner.find_device_by_address(self.address, timeout=10)

        def wanted(device, adv):
            return (adv.local_name or device.name) == self.name and NUS in adv.service_uuids

        return await BleakScanner.find_device_by_filter(wanted, timeout=10)

    def held(self):
        """The ESP32's address if this computer still holds a link to it (a bridge killed without
        disconnecting): the ESP32 takes one phone at a time and doesn't advertise while it lasts."""
        address = self.address
        if not address:
            try:
                with open(LAST_ADDRESS) as f:
                    address = f.read().strip()
            except OSError:
                return None
        try:
            info = subprocess.run(["bluetoothctl", "info", address], capture_output=True, text=True, timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            return None
        return address if "Connected: yes" in info.stdout else None

    async def run(self):
        from bleak import BleakClient, BleakScanner
        from bleak.exc import BleakError

        backoff = 1
        while True:
            self.hub.set_state(state="scanning", name=None, address=None, mtu=None)
            try:
                device = await self.find(BleakScanner)
            except (BleakError, OSError) as e:  # no adapter, or it is off
                say(f"scan failed: {e}")
                self.hub.set_state(state="disconnected")
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 10)
                continue
            if device is None:  # not found in 10 s: keep looking
                held = await asyncio.to_thread(self.held)
                if held:
                    say(f"{held} is still connected to this computer: disconnecting it")
                    await asyncio.to_thread(subprocess.run, ["bluetoothctl", "disconnect", held],
                                            capture_output=True, timeout=10)
                continue
            self.hub.set_state(state="connecting", name=device.name, address=device.address)
            lost = asyncio.Event()
            client = BleakClient(device, disconnected_callback=lambda _: lost.set())
            try:
                await client.connect()
                rx = client.services.get_characteristic(RX)
                if rx is None or client.services.get_characteristic(TX) is None:
                    raise BleakError("no Nordic UART service")
                self.response = "write-without-response" not in rx.properties
                for _ in range(20):  # BlueZ fills in the MTU shortly after connecting
                    if rx.max_write_without_response_size > 20:
                        break
                    await asyncio.sleep(0.1)
                self.piece = min(rx.max_write_without_response_size, ATT_VALUE_MAX)
                mtu = rx.max_write_without_response_size + 3
                if self.hub.dump:
                    self.hub.dump.buf = b""
                await client.start_notify(TX, lambda _, data: self.hub.notification(data))
                self.client = client
                self.hub.set_state(state="connected", mtu=mtu)
                try:
                    with open(LAST_ADDRESS, "w") as f:
                        f.write(device.address)
                except OSError:
                    pass
                backoff = 1
                await lost.wait()
                say("disconnected")
            except Exception as e:  # BleakError, a timeout, D-Bus: try again
                say(f"connection failed: {e!r}")
            finally:
                self.client = None
                try:
                    await client.disconnect()
                except Exception:  # already gone
                    pass
            self.hub.set_state(state="disconnected", mtu=None)
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 10)

    async def command(self, text):
        client = self.client
        if client is None:
            say(f"not connected, dropped: {text.strip()!r}")
            return
        data = text.encode()
        async with self.write_lock:  # one message's pieces stay together
            try:
                for i in range(0, len(data), self.piece):
                    await client.write_gatt_char(RX, data[i:i + self.piece], response=self.response)
            except Exception as e:  # the link went away mid-write
                say(f"write failed: {e}")
                return
        say(f"> {text.strip()!r}")


class SimHand:
    """A plausible hand with the ESP32 in front of it: the frames at their rates, answers to commands."""

    def __init__(self, hub, mtu):
        self.hub, self.cap = hub, mtu - 3
        self.period, self.streams = 0.1, ST_VOICE
        self.t0 = time.monotonic()
        self.heard, self.heard_n, self.run_n, self.f_n, self.h_n, self.g_n = 255, 0, 0, 0, 0, 0
        self.awake, self.env, self.emg_t = 0, 400.0, 0.0

    def send(self, frames):
        for note in pack(frames, self.cap):
            self.hub.notification(note)

    def telemetry(self, t):
        phase = (math.sin(2 * math.pi * t / 8) + 1) / 2  # 0 open .. 1 closed, an 8 s cycle
        closing = math.cos(2 * math.pi * t / 8) > 0
        action = 6 if phase > 0.9 else 7 if phase < 0.1 else 2 if closing else 3  # holding, open, closing, opening
        closure = int(phase * 100)
        p = struct.pack("<IBBBBHBBHHHHBB", int(t * 1000) & 0xFFFFFFFF, action, 3, 1 | 8 | 16 | 32, closure,
                        int(1200 + 800 * phase), max(0, 90 - int(t / 60)), 40 + random.randint(0, 10),
                        int(self.env), 1200, 300 + int(500 * phase), 800, self.heard, self.heard_n)
        for i in range(3):
            deg = phase * (900 + 150 * i)
            ma = int(150 + 500 * phase + random.randint(-20, 20)) * (1 if closing else -1)
            p += struct.pack("<BBbBhhhhhhhhhBBB", i + 1, 2, 7 if closing else 2, 1 | 2 | 4, int(deg), int(deg + 30),
                             1000 + 150 * i, ma, ma, int(ma * 0.8), int(ma * 0.9), int(max(0, ma - 300)),
                             300 if closing else 0, 78, 34 + i + int(4 * phase), 0)
        return b"T" + bytes([VERSION]) + p

    def voice(self, t):
        self.run_n = (self.run_n + 1) & 0xFF
        self.awake = 6 if random.random() < 0.02 else max(0, self.awake - 1)
        probs = [random.randint(0, 40) for _ in range(20)]
        probs[random.randrange(20)] = random.randint(100, 255) if self.awake else random.randint(40, 120)
        level = int(-45 + 10 * math.sin(t))
        return b"V" + struct.pack("<BBbbbB", self.run_n, self.awake, level, level + 6, -55, 60) + bytes(probs)

    def spectro(self, t):
        out = bytes([self.f_n])
        for k in range(F_FRAMES):
            c = (t + k * 0.02) * 10 % BANDS  # a blob crossing the bands every 4 s
            out += bytes(min(255, max(0, int(2 * (-70 + 45 * math.exp(-((b - c) / 3) ** 2) + random.uniform(-3, 3) + 100))))
                         for b in range(BANDS))
        self.f_n = (self.f_n + F_FRAMES) & 0xFF
        return b"F" + out

    def field(self, t):
        out = bytes([self.h_n])
        for k in range(H_SAMPLES):
            s = t + k * 0.01
            out += struct.pack("<hhh", int(1500 * math.sin(2 * math.pi * 0.5 * s)),
                               int(1000 * math.sin(2 * math.pi * 0.3 * s + 1)), int(-2000 + 500 * math.sin(2 * math.pi * 0.2 * s)))
        self.h_n = (self.h_n + H_SAMPLES) & 0xFF
        return b"H" + out

    def emg(self, t):
        """Raw 12-bit readings at 500 Hz resting near 400, a 1 s clench every 5 s; env smooths them."""
        raw = []
        for _ in range(G_SAMPLES):
            self.emg_t += 0.002
            burst = math.sin(math.pi * min(self.emg_t % 5, 1)) ** 2
            r = 400 + 1400 * burst + random.gauss(0, 25 + 400 * burst)
            raw.append(min(4095, max(0, int(r))))
            self.env += (abs(r) - self.env) * 0.02
        out = bytes([self.g_n]) + struct.pack(f"<HH{G_SAMPLES}H", int(self.env), 1200, *raw)
        self.g_n = (self.g_n + G_SAMPLES) & 0xFF
        return b"G" + out

    def status(self, t):
        return b"E" + bytes([VERSION]) + struct.pack("<BBHHIH", 1, 0, 0, int(t / 2) & 0xFFFF, int(t * 1000) & 0xFFFFFFFF,
                                                     self.cap + 3)

    def text(self, s):
        b = s.encode()[:TEXT_MAX]
        return b"M" + bytes([len(b)]) + b

    async def command(self, text):
        for line in text.splitlines():
            line = line.strip("\r")
            if not line.strip():
                continue
            say(f"> {line!r}")
            words = line.split()
            if len(line) > LINE_MAX:
                reply = "ERR line too long"
            elif words[0] == "@period" and len(words) == 2 and words[1].lstrip("-").isdigit():
                ms = (min(max(int(words[1]), 20), 2550) + 5) // 10 * 10
                self.period = ms / 1000
                reply = f"OK @period {ms}"
            elif words[0] == "@streams" and len(words) == 2 and words[1].isdigit() and int(words[1]) <= 15:
                self.streams = int(words[1])
                reply = f"OK @streams {self.streams}"
            elif line.startswith("@"):
                reply = f"ERR {line}"[:TEXT_MAX - 1]
            else:
                reply = f"OK {words[0]}"
                if words[0] in ("grab", "open", "point"):  # as if the voice had heard it
                    self.heard, self.heard_n = random.randrange(20), (self.heard_n + 1) & 0xFF
            self.send([self.text(reply + "\n")])

    async def run(self):
        self.hub.set_state(state="connected", name="Brazo (sim)", address="sim", mtu=self.cap + 3)
        due = {"T": 0.0, "V": 0.0, "F": 0.0, "H": 0.0, "G": 0.0, "E": 0.0}
        every = {"V": 0.16, "F": 0.04, "H": 0.05, "G": 0.04, "E": 1.0}
        make = {"T": self.telemetry, "V": self.voice, "F": self.spectro, "H": self.field, "G": self.emg, "E": self.status}
        wanted = {"V": ST_VOICE, "F": ST_SPECTRO, "H": ST_FIELD, "G": ST_EMG}
        while True:
            await asyncio.sleep(0.005)
            t = time.monotonic() - self.t0
            frames = []
            for kind in due:
                if t < due[kind]:
                    continue
                due[kind] = max(due[kind] + every.get(kind, self.period), t - 0.5)  # no bursts after a stall
                if kind not in wanted or self.streams & wanted[kind]:
                    frames.append(make[kind](t))
            if frames:
                self.send(frames)


def origin_allowed(request):
    """Non-browser clients send no Origin. Browsers: pages from this machine, the deployed app, or
    the host name the bridge was reached by (a phone opening the dev server on this laptop)."""
    origin = request.headers.get("Origin")
    if origin is None or origin.rstrip("/") in APP_ORIGINS:
        return True
    host = urlsplit(origin).hostname or ""
    reached_as = urlsplit("//" + request.headers.get("Host", "")).hostname or ""
    return host in LOCAL_HOSTS or host == reached_as


async def main_async(args):
    hub = Hub(args.dump)
    device = SimHand(hub, args.mtu) if args.sim else BleLink(hub, args.name, args.address)

    async def handler(ws):
        hub.clients.add(ws)
        peer = "%s:%s" % ws.remote_address[:2]
        say(f"client {peer} connected ({len(hub.clients)})")
        try:
            await ws.send(json.dumps(hub.state))
            async for message in ws:
                if isinstance(message, bytes):
                    say(f"client {peer}: binary message ignored")
                elif message.strip():
                    await device.command(message if message.endswith("\n") else message + "\n")
        except Exception as e:  # a client going away must not stop the bridge
            if type(e).__name__ not in ("ConnectionClosedOK", "ConnectionClosedError"):
                say(f"client {peer}: {e!r}")
        finally:
            hub.clients.discard(ws)
            say(f"client {peer} left ({len(hub.clients)})")

    def check_origin(connection, request):
        if not origin_allowed(request):
            say(f"refused a connection from origin {request.headers.get('Origin')}")
            return connection.respond(403, "origin not allowed\n")
        return None

    async with serve(handler, args.host, args.port, process_request=check_origin, max_size=1 << 16):
        say(f"WebSocket on ws://{args.host}:{args.port}" + (" (simulated hand)" if args.sim else ""))
        await device.run()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--host", default="127.0.0.1", help="WebSocket address (0.0.0.0: reachable from the LAN)")
    parser.add_argument("--port", type=int, default=8766, help="WebSocket port (default 8766)")
    parser.add_argument("--name", default="Brazo", help="the device name to look for (default Brazo)")
    parser.add_argument("--address", help="connect to this Bluetooth address instead of looking by name")
    parser.add_argument("--sim", action="store_true", help="no Bluetooth: a simulated hand")
    parser.add_argument("--mtu", type=int, default=517, help="--sim: the MTU its notifications are packed for")
    parser.add_argument("--dump", action="store_true", help="print each frame, decoded")
    parser.add_argument("--origin", action="append", default=[],
                        help="also accept pages from this origin (e.g. another deployment's https://...)")
    args = parser.parse_args()
    APP_ORIGINS.update(o.rstrip("/") for o in args.origin)
    if not 23 <= args.mtu <= 517:
        parser.error("--mtu must be 23..517")
    signal.signal(signal.SIGTERM, signal.default_int_handler)  # like Ctrl-C: the link is closed on the way out
    try:
        asyncio.run(main_async(args))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
