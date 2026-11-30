"""Device reachability: every Art-Net target answers ICMP echo (ping) or not.

Every ``interval`` seconds one round pings each distinct IP of the patch (spinner targets and DMX nodes) from
``[artnet] source_ip`` and collects the replies for ``timeout`` seconds. A device seen before goes offline after
``misses`` rounds in a row without a reply; one never seen goes offline after its first miss. The ICMP socket is a
datagram ("ping") socket, which needs no root on Linux (``net.ipv4.ping_group_range``) or macOS.

The off-site rule of Art-Net applies here too: without ``source_ip``, or while that address is not on this host
(the Art-Net cable is out, the Pi is off site), nothing is sent, so pings to the public 2.0.0.0/8 never leave
through the default route. Online means the network answers, not that the LEDs or the motor work.

設備連線狀態：每 interval 秒從 source_ip 對 patch 裡每個 IP（轉燈、DMX 控箱）送一次 ping，等 timeout 秒收回應。
看過的設備連續 misses 輪沒回應才算離線，從沒回應過的第一次沒回應就算離線。沒設定 source_ip 或位址不在本機
（離場、網路線沒接）時不送，避免 ping 從預設閘道送到網際網路。在線只代表網路通，不代表燈條或馬達正常。
"""

from __future__ import annotations

import errno
import select
import socket
import struct
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from threading import Event, Lock, Thread
from typing import Any

DEFAULT_INTERVAL_SECONDS = 10.0
DEFAULT_TIMEOUT_SECONDS = 1.0
DEFAULT_MISSES = 3
ARP_TABLE = "/proc/net/arp"

# 一輪 ping 的結果：IP → 往返毫秒（沒回應的不在裡面）。 / One round: IP -> round trip in ms (no reply = absent).
Pinger = Callable[[Sequence[str], str, float, int], dict[str, float]]


def devices_from_patch(patch: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Distinct IPs of the patch (``control.patch_table``) with what each one drives, spinners first."""
    devices: dict[str, dict[str, Any]] = {}

    def device(ip: str, kind: str, name: str) -> dict[str, Any]:
        return devices.setdefault(ip, {"ip": ip, "kind": kind, "name": name, "units": [], "fixtures": {}})

    for spinner in patch.get("spinners", []):
        device(spinner["ip"], "spinner", f"spinner-{spinner['unitId']}")["units"].append(spinner["unitId"])
    for node in patch.get("nodes", []):
        device(node["ip"], "node", node["name"])
    for group, fixtures in patch.get("fixtures", {}).items():
        for fixture in fixtures:
            entry = device(fixture["ip"], "node", fixture["node"])
            entry["fixtures"].setdefault(group, []).append(fixture["id"])
    order = {"spinner": 0, "node": 1}
    return sorted(devices.values(), key=lambda entry: (order[entry["kind"]], tuple(int(part) for part in entry["ip"].split("."))))


def _checksum(data: bytes) -> int:
    if len(data) % 2:
        data += b"\0"
    total = sum(struct.unpack(f"!{len(data) // 2}H", data))
    total = (total >> 16) + (total & 0xFFFF)
    total += total >> 16
    return ~total & 0xFFFF


def _echo_request(sequence: int) -> bytes:
    payload = b"tph-art-museum"
    header = struct.pack("!BBHHH", 8, 0, 0, 0, sequence)
    return struct.pack("!BBHHH", 8, 0, _checksum(header + payload), 0, sequence) + payload


def icmp_ping(ips: Sequence[str], source_ip: str, timeout: float, sequence: int) -> dict[str, float]:
    """One echo request to each IP from ``source_ip`` over a datagram ICMP socket; replies within ``timeout``.

    The kernel sets the identifier and keeps other programs' replies away; the sequence number drops a late reply
    from the previous round. macOS hands back the IP header too, Linux does not."""
    sequence &= 0xFFFF
    sent: dict[str, float] = {}
    replies: dict[str, float] = {}
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_ICMP) as sock:
        sock.bind((source_ip, 0))
        sock.setblocking(False)
        packet = _echo_request(sequence)
        for ip in ips:
            try:
                sock.sendto(packet, (ip, 0))
            except OSError as error:
                # 沒有路由、ARP 失敗等：這台這輪算沒回應。 / No route, ARP failure, ...: no reply this round.
                if error.errno not in (errno.EHOSTUNREACH, errno.ENETUNREACH, errno.EHOSTDOWN, errno.EAGAIN):
                    raise
                continue
            sent[ip] = time.perf_counter()
        deadline = time.perf_counter() + timeout
        while len(replies) < len(sent):
            left = deadline - time.perf_counter()
            if left <= 0 or not select.select([sock], [], [], left)[0]:
                break
            try:
                data, (address, _port) = sock.recvfrom(1024)
            except OSError:
                continue
            if data and data[0] >> 4 == 4:  # macOS：前面帶 IP 標頭。 / macOS: IP header first.
                data = data[(data[0] & 0x0F) * 4:]
            if len(data) < 8 or data[0] != 0 or address not in sent or address in replies:
                continue
            if struct.unpack("!H", data[6:8])[0] != sequence:
                continue
            replies[address] = round((time.perf_counter() - sent[address]) * 1000, 2)
    return replies


def read_arp(path: str = ARP_TABLE) -> dict[str, str]:
    """IP -> MAC of the complete entries of the Linux ARP table; empty where there is none (macOS)."""
    try:
        with open(path, encoding="ascii") as table:
            rows = table.read().splitlines()[1:]
    except OSError:
        return {}
    result = {}
    for row in rows:
        fields = row.split()
        if len(fields) >= 4 and fields[2] == "0x2":
            result[fields[0]] = fields[3]
    return result


class DeviceMonitor:
    """Pings the patch's devices in a background thread; ``state`` is the ``/api/devices`` answer."""

    def __init__(
        self,
        devices: Sequence[Mapping[str, Any]],
        source_ip: str | None,
        *,
        interval: float = DEFAULT_INTERVAL_SECONDS,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        misses: int = DEFAULT_MISSES,
        pinger: Pinger = icmp_ping,
        available: Callable[[str], bool] | None = None,
        arp: Callable[[], Mapping[str, str]] = read_arp,
        clock: Callable[[], float] = time.time,
        log: Callable[[str], None] | None = None,
    ) -> None:
        if available is None:
            from .output import source_available as available
        self.source_ip = source_ip
        self.interval = interval
        self.timeout = timeout
        self.misses = misses
        self.pinger = pinger
        self.available = available
        self.arp = arp
        self.clock = clock
        self.log = log or (lambda line: print(line, file=sys.stderr, flush=True))
        self.lock = Lock()
        self._devices = [
            {**{key: device[key] for key in ("ip", "kind", "name")}, "units": list(device["units"]),
             "fixtures": {group: list(ids) for group, ids in device["fixtures"].items()},
             "online": None, "rttMs": None, "mac": None, "lastSeenAt": None, "changedAt": None, "missed": 0}
            for device in devices
        ]
        self._status = "disabled" if source_ip is None else "starting"
        self._message: str | None = None
        self._checked_at: float | None = None
        self._rounds = 0
        self._stop = Event()
        self._thread: Thread | None = None

    def start(self) -> None:
        if self.source_ip is None or not self._devices or self._thread is not None:
            return
        self._thread = Thread(target=self._run, name="device-monitor", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=self.timeout + 1)

    def _run(self) -> None:
        while not self._stop.is_set():
            started = time.monotonic()
            self.check()
            self._stop.wait(max(0.0, self.interval - (time.monotonic() - started)))

    def check(self) -> None:
        """One round (the thread calls this every ``interval``)."""
        if self.source_ip is None:
            return
        try:
            present = self.available(self.source_ip)
        except OSError as error:
            present, problem = False, f"source check failed: {error}"
        else:
            problem = None
        if not present:
            self._pause("paused", problem)
            return
        self._rounds += 1
        try:
            replies = self.pinger([device["ip"] for device in self._devices], self.source_ip, self.timeout, self._rounds)
        except OSError as error:
            self._pause("error", f"ICMP failed: {error}")
            return
        macs = self.arp()
        now = self.clock()
        changes = []
        with self.lock:
            first = self._status != "checking"
            self._status, self._message, self._checked_at = "checking", None, now
            for device in self._devices:
                was = device["online"]
                if device["ip"] in replies:
                    device.update(online=True, rttMs=replies[device["ip"]], lastSeenAt=now, missed=0)
                else:
                    device["missed"] += 1
                    device["rttMs"] = None
                    if device["lastSeenAt"] is None or device["missed"] >= self.misses:
                        device["online"] = False
                device["mac"] = macs.get(device["ip"], device["mac"])
                if device["online"] != was:
                    device["changedAt"] = now
                    if was is not None:
                        changes.append(device)
            online = sum(device["online"] is True for device in self._devices)
            offline = [device["name"] for device in self._devices if device["online"] is False]
        if first:
            self.log(f"devices: {online}/{len(self._devices)} answer ping from {self.source_ip}"
                     + (f"; offline: {', '.join(offline)}" if offline else ""))
        for device in changes:
            self.log(f"device {device['name']} ({device['ip']}) is {'online' if device['online'] else 'offline'}")

    def _pause(self, status: str, message: str | None) -> None:
        with self.lock:
            if self._status != status:
                self.log(f"devices: check {status}: " + (message or f"{self.source_ip} ([artnet] source_ip) is not on this host"))
            self._status, self._message = status, message
            # 離場時結果沒有意義：改成未知，保留最後回應時間。 / Off site the results mean nothing: unknown, last seen kept.
            for device in self._devices:
                device.update(online=None, rttMs=None, missed=0)

    def state(self) -> dict[str, Any]:
        with self.lock:
            devices = [{key: value for key, value in device.items() if key != "missed"} for device in self._devices]
            return {
                "status": self._status,
                "message": self._message,
                "sourceIp": self.source_ip,
                "intervalSeconds": self.interval,
                "checkedAt": self._checked_at,
                "online": sum(device["online"] is True for device in devices),
                "offline": sum(device["online"] is False for device in devices),
                "total": len(devices),
                "devices": devices,
            }
