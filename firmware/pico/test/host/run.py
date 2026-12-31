#!/usr/bin/env python3
"""Runs the Pico application of this directory against a real server.

It checks what no unit test can: the server patches the UF2, the application
stores the settings, connects, takes an update over the network, and opens the
Wi-Fi setup. Needs Linux with user namespaces, bun, busybox, and curl.

    run.py PICO_W_BUILD HOST_BUILD
"""

import json
import os
import shutil
import signal
import ssl
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

if os.environ.get("IN_NAMESPACE") is None:
    os.environ["IN_NAMESPACE"] = "1"
    os.execvp("unshare", ["unshare", "-Urnm", sys.executable, *sys.argv])

PICO, HOST = Path(sys.argv[1]), Path(sys.argv[2])
SERVER = Path(__file__).resolve().parents[4] / "apps" / "server"
if len(sys.argv) > 3:
    SERVER = Path(sys.argv[3])
WORK = Path(tempfile.mkdtemp(prefix="pico-host-"))
DATA, FLASH, NETWORKS, PHONE = WORK / "data", WORK / "flash.bin", WORK / "networks", WORK / "phone"
ADDRESS = "10.9.0.1:8443"
SCRIPT = """import { DeviceEntrypoint } from "@devicesdk/core";
export class Test extends DeviceEntrypoint {}
export default Test;"""


def sh(*command):
    subprocess.run(command, check=True)


def wait_for(what, check, seconds=30):
    end = time.time() + seconds
    while time.time() < end:
        result = check()
        if result:
            print(f"ok   {what}")
            return result
        time.sleep(0.2)
    print(board.log(), result)
    sys.exit(f"FAIL {what}")


def expect(what, ok):
    if not ok:
        print(board.log())
        sys.exit(f"FAIL {what}")
    print(f"ok   {what}")


class Api:
    token = None

    def __call__(self, method, path, body=None):
        request = urllib.request.Request(
            f"https://{ADDRESS}{path}",
            method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Content-Type": "application/json"},
        )
        if self.token:
            request.add_header("Authorization", f"Bearer {self.token}")
        context = ssl._create_unverified_context()
        try:
            with urllib.request.urlopen(request, context=context, timeout=30) as response:
                self.headers = response.headers
                data = response.read()
        except urllib.error.HTTPError as error:
            sys.exit(f"FAIL {method} {path}: {error.code} {error.read().decode()}")
        if response.headers.get_content_type() == "application/json":
            return json.loads(data).get("result")
        return data


class Board:
    """Power on; it starts again after a restart, like the board with its bootloader."""

    def __init__(self):
        self.process = None
        self.text = ""
        self.slots = []

    def start(self, **env):
        slot = subprocess.run(
            [HOST / "board-0", FLASH, "--choose"], check=True, capture_output=True, text=True
        ).stdout.strip()
        self.slots.append(int(slot))
        self.out = open(WORK / f"board-{len(self.slots)}.log", "w+")
        self.process = subprocess.Popen(
            [HOST / f"board-{slot}", FLASH],
            stdout=self.out,
            stderr=subprocess.STDOUT,
            env={**os.environ, "BOARD_NETWORKS": str(NETWORKS), "BOARD_PHONE": str(PHONE), **env},
        )

    def log(self):
        self.out.flush()
        return Path(self.out.name).read_text()

    def restarted(self):
        code = self.process.poll()
        if code not in (None, 42):
            print(self.log())
            sys.exit(f"FAIL the board stopped with code {code}")
        return code == 42

    def off(self):
        self.process.kill()
        self.process.wait()


def flash_uf2(uf2):
    flash = bytearray(b"\xff" * (2 * 1024 * 1024))
    for at in range(0, len(uf2), 512):
        address, size = struct.unpack_from("<II", uf2, at + 12)
        flash[address - 0x10000000 : address - 0x10000000 + size] = uf2[at + 32 : at + 32 + size]
    FLASH.write_bytes(flash)


def start_server():
    server = subprocess.Popen(
        ["bun", "run", "src/server.ts"],
        cwd=SERVER,
        stdout=open(WORK / "server.log", "a"),
        stderr=subprocess.STDOUT,
        env={
            **os.environ,
            "DATA_DIR": str(DATA),
            "PORT": "8443",
            "MDNS_ENABLED": "0",
            # The app image of this test has no attestation from GitHub.
            "NODE_ENV": "test",
            "DEVICESDK_OTA_ATTESTATION_CMD": "/bin/true",
        },
    )
    for _ in range(150):
        if subprocess.run(["curl", "-sfko", "/dev/null", f"https://{ADDRESS}/ready"]).returncode == 0:
            return server
        time.sleep(0.2)
    print((WORK / "server.log").read_text()[-3000:])
    sys.exit("FAIL the server did not start")


# Network of the house (tap-sta) and of the board (tap-ap).
sh("ip", "link", "set", "lo", "up")
for tap in ("tap-sta", "tap-ap"):
    sh("ip", "tuntap", "add", tap, "mode", "tap")
    sh("ip", "link", "set", tap, "up")
sh("ip", "address", "add", "10.9.0.1/24", "dev", "tap-sta")

firmwares = DATA / "firmwares"
firmwares.mkdir(parents=True)
shutil.copy(PICO / "devicesdk-client.uf2", firmwares / "devicesdk-pico-w-client.uf2")
app = bytearray((PICO / "devicesdk-app.bin").read_bytes())
version = app[24:56].rstrip(b"\0")
app[24 : 24 + len(version)] = version[:-10] + b"0000000002"
(firmwares / "pico-w-app.bin").write_bytes(app)
manifest = json.loads((SERVER / "../../firmware/pico/package.json").read_text())
(firmwares / ".version-pico").write_text(manifest["version"])
NETWORKS.write_text("home secret-password\n")

api = Api()
board = Board()
server = start_server()
try:
    api("POST", "/v1/auth/register", {"email": "test@example.com", "password": "password123"})
    api.token = api.headers["Set-Cookie"].split(";")[0].split("=", 1)[1]
    api("POST", "/v1/projects", {"project_slug": "house", "name": "House"})
    device = "/v1/projects/house/devices/pico"
    api("POST", "/v1/projects/house/devices", {"device_id": "pico", "name": "Pico"})
    api("PUT", f"{device}/script", {"script": SCRIPT, "message": "test"})

    def status():
        return api("GET", f"{device}/status")

    def attempt():
        return (api("GET", "/v1/projects/house/ota")["devices"][0].get("last_attempt") or {}).get("status")

    def download(ssid, password):
        body = {"device_type": "pico-w", "ssid": ssid, "pass": password, "host": ADDRESS}
        flash_uf2(api("POST", f"{device}/firmware", body))

    # ------------------------------------------------- first start, update
    download("home", "secret-password")
    board.start()
    wait_for("connects with the settings of the image", lambda: status()["connected"])
    wait_for("announces updates", lambda: "ota" in status()["capabilities"] and status()["build_seq"] == 1)
    api("POST", "/v1/admin/ota/sign", {"target": "pico-w"})
    api("POST", f"{device}/ota", {"confirm": True})
    wait_for("installs the update", board.restarted, 60)
    size_b, start_b = struct.unpack_from("<II", app, 16)
    slot_b = 0xA000 + 964 * 1024
    written = FLASH.read_bytes()[slot_b : slot_b + size_b]
    expect("the flash has the image of slot B", written == app[start_b : start_b + size_b])

    # Nobody confirms it: the server is off.
    trial = FLASH.read_bytes()
    server.send_signal(signal.SIGTERM)
    server.wait()
    board.start(BOARD_TIME_SCALE="50")
    wait_for("goes back when nobody confirms", board.restarted, 60)
    board.start()
    board.off()
    expect("starts the old firmware", board.slots[-2:] == [1, 0])

    FLASH.write_bytes(trial)
    server = start_server()
    board.start()
    wait_for("the new firmware keeps the settings and is confirmed", lambda: attempt() == "committed")
    expect("the server sees the new build", status()["build_seq"] == 2)
    board.off()
    board.start()
    wait_for("the new firmware stays", lambda: status()["connected"] and board.slots[-1] == 1)

    # -------------------------------------------------- connection comes back
    before = status()["connected_since"]
    server.send_signal(signal.SIGTERM)
    server.wait()
    server = start_server()
    wait_for("connects again after the server restarts", lambda: status().get("connected_since") not in (None, before), 60)
    NETWORKS.write_text("")
    wait_for("notices that the router is off", lambda: "link lost" in board.log())
    NETWORKS.write_text("home secret-password\n")
    wait_for("connects again after the router restarts", lambda: board.log().count("connected to home") == 2, 60)
    board.off()

    # -------------------------------------------------- Wi-Fi setup
    setup = api("GET", f"{device}/wifi-setup")
    opened = f"access point {setup['network']} {setup['password']}"
    board.start(BOARD_TIME_SCALE="20")
    wait_for("connects at high speed", lambda: "connected to home" in board.log())
    NETWORKS.write_text("")
    lost_at = time.time()
    wait_for("opens the setup network when the Wi-Fi disappears", lambda: opened in board.log(), 40)
    expect("but not before five minutes", time.time() - lost_at > 290 / 20)
    NETWORKS.write_text("home secret-password\n")
    wait_for("joins the Wi-Fi again when it is back", lambda: board.log().count("connected to home") == 2, 60)
    board.off()

    download("home", "wrong")
    setup = api("GET", f"{device}/wifi-setup")
    board.start(BOARD_TIME_SCALE="20")
    opened = f"access point {setup['network']} {setup['password']}"
    wait_for("opens the setup network with the password of the dashboard", lambda: opened in board.log())
    wait_for("tries the known Wi-Fi again without a phone", lambda: board.log().count(opened) == 2, 60)
    board.off()

    PHONE.touch()
    board.start(BOARD_TIME_SCALE="20")
    wait_for("opens the setup network", lambda: opened in board.log())
    time.sleep(20)  # more than the five minutes that it waits for a phone
    expect("stays open with a phone", board.log().count(opened) == 1)
    board.off()
    # From here at normal speed: the phone needs the time.
    download("", "")
    setup = api("GET", f"{device}/wifi-setup")
    board.start()
    opened = f"access point {setup['network']} {setup['password']}"
    wait_for("opens it at once without a Wi-Fi name", lambda: opened in board.log(), 5)

    lease = WORK / "lease.sh"
    lease.write_text(
        '#!/bin/sh\n[ "$1" = bound ] && ip address add $ip/24 dev $interface && echo $ip $router $dns > '
        f"{WORK}/lease\n"
    )
    lease.chmod(0o755)
    sh("busybox", "udhcpc", "-q", "-n", "-f", "-i", "tap-ap", "-s", str(lease))
    expect("gives the phone an address", (WORK / "lease").read_text().split() == ["192.168.4.2", "192.168.4.1", "192.168.4.1"])
    dns = subprocess.run(
        ["busybox", "nslookup", "-type=a", "connectivitycheck.gstatic.com", "192.168.4.1"], capture_output=True, text=True
    ).stdout
    expect("answers every name with the board", "Address: 192.168.4.1" in dns)

    def curl(*args):
        return subprocess.run(
            ["curl", "-sS", "-m", "10", "-i", *args], capture_output=True, text=True
        ).stdout

    expect("sends the phone to the page", "Location: http://192.168.4.1/" in curl("http://192.168.4.1/generate_204"))
    page = curl("http://192.168.4.1/")
    expect("shows the networks", all(t in page for t in ("home", "neighbour", "&lt;b&gt;&amp;", "</html>", ADDRESS)))
    parallel = [subprocess.Popen(["curl", "-sS", "-m", "10", "http://192.168.4.1/"], stdout=subprocess.PIPE) for _ in range(4)]
    expect("serves four connections at once", all(b"</html>" in p.communicate()[0] for p in parallel))
    form = ["--data-urlencode", "ssid=home", "--data-urlencode", f"host={ADDRESS}", "http://192.168.4.1/save"]
    expect("refuses a short password", "class=error" in curl("--data-urlencode", "pass=short", *form))
    expect("saves", "Saved" in curl("--data-urlencode", "pass=secret-password", *form))
    wait_for("restarts", board.restarted)
    board.start()
    wait_for("connects with the new settings", lambda: status()["connected"])
    print("\nAll good.")
finally:
    if board.process and board.process.poll() is None:
        board.off()
    server.terminate()
    if os.environ.get("KEEP"):
        print(WORK)
    else:
        shutil.rmtree(WORK, ignore_errors=True)
