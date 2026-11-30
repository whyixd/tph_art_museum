import json
import unittest
import urllib.request
from threading import Thread

from moon_observe_backend.control import PresetStore, make_server
from moon_observe_backend.devices import DeviceMonitor, _checksum, _echo_request, devices_from_patch, icmp_ping, read_arp

PATCH = {
    "spinners": [{"unitId": 1, "ip": "2.0.0.201"}, {"unitId": 2, "ip": "2.0.0.202"}],
    "nodes": [{"name": "box-101", "ip": "2.0.0.101", "universe": 0}, {"name": "wash", "ip": "2.0.0.20", "universe": 0}],
    "fixtures": {
        "ball": [{"id": 1, "node": "box-101", "ip": "2.0.0.101"}, {"id": 2, "node": "box-101", "ip": "2.0.0.101"}],
        "wash": [{"id": 1, "node": "wash", "ip": "2.0.0.20"}],
    },
}


class FakePinger:
    def __init__(self) -> None:
        self.answering: set[str] = set()
        self.calls: list[tuple[list[str], str]] = []

    def __call__(self, ips, source_ip, _timeout, _sequence):
        self.calls.append((list(ips), source_ip))
        return {ip: 0.5 for ip in ips if ip in self.answering}


def monitor(pinger, *, present=True, source="2.0.0.10", logs=None):
    state = {"present": present}
    return DeviceMonitor(devices_from_patch(PATCH), source, pinger=pinger, available=lambda _ip: state["present"],
                         arp=lambda: {"2.0.0.201": "aa:bb"}, clock=lambda: 100.0,
                         log=(logs.append if logs is not None else lambda _line: None)), state


def by_ip(state):
    return {device["ip"]: device for device in state["devices"]}


class DevicesFromPatchTest(unittest.TestCase):
    def test_distinct_ips_with_what_they_drive_spinners_first(self) -> None:
        devices = devices_from_patch(PATCH)
        self.assertEqual([device["ip"] for device in devices], ["2.0.0.201", "2.0.0.202", "2.0.0.20", "2.0.0.101"])
        self.assertEqual(devices[0]["units"], [1])
        self.assertEqual(devices[3]["fixtures"], {"ball": [1, 2]})
        self.assertEqual(devices[2]["name"], "wash")


class DeviceMonitorTest(unittest.TestCase):
    def test_online_offline_and_misses(self) -> None:
        pinger = FakePinger()
        pinger.answering = {"2.0.0.201", "2.0.0.20"}
        logs: list[str] = []
        devices, _ = monitor(pinger, logs=logs)
        devices.check()
        state = devices.state()
        self.assertEqual((state["status"], state["online"], state["offline"], state["total"]), ("checking", 2, 2, 4))
        self.assertEqual(by_ip(state)["2.0.0.201"]["rttMs"], 0.5)
        self.assertEqual(by_ip(state)["2.0.0.201"]["mac"], "aa:bb")
        self.assertIs(by_ip(state)["2.0.0.202"]["online"], False)  # 從沒回應過：第一次就離線 / never seen
        self.assertIn("2/4 answer ping", logs[0])
        self.assertEqual(pinger.calls[0][1], "2.0.0.10")
        # 看過的設備要連續 3 輪沒回應才離線。 / A device seen before needs 3 misses.
        pinger.answering = {"2.0.0.20"}
        devices.check()
        devices.check()
        self.assertIs(by_ip(devices.state())["2.0.0.201"]["online"], True)
        self.assertIsNone(by_ip(devices.state())["2.0.0.201"]["rttMs"])
        devices.check()
        self.assertIs(by_ip(devices.state())["2.0.0.201"]["online"], False)
        self.assertEqual(logs[-1], "device spinner-1 (2.0.0.201) is offline")
        pinger.answering = {"2.0.0.20", "2.0.0.201"}
        devices.check()
        self.assertIs(by_ip(devices.state())["2.0.0.201"]["online"], True)
        self.assertEqual(logs[-1], "device spinner-1 (2.0.0.201) is online")
        self.assertEqual(by_ip(devices.state())["2.0.0.201"]["lastSeenAt"], 100.0)

    def test_nothing_is_sent_while_the_source_address_is_missing(self) -> None:
        pinger = FakePinger()
        pinger.answering = {"2.0.0.201"}
        devices, source = monitor(pinger)
        devices.check()
        source["present"] = False
        devices.check()
        state = devices.state()
        self.assertEqual(len(pinger.calls), 1)
        self.assertEqual(state["status"], "paused")
        self.assertEqual((state["online"], state["offline"]), (0, 0))
        self.assertEqual(by_ip(state)["2.0.0.201"]["lastSeenAt"], 100.0)
        source["present"] = True
        devices.check()
        self.assertEqual(devices.state()["status"], "checking")

    def test_without_source_ip_it_is_disabled_and_never_pings(self) -> None:
        pinger = FakePinger()
        devices, _ = monitor(pinger, source=None)
        devices.start()
        devices.check()
        self.assertEqual(devices.state()["status"], "disabled")
        self.assertEqual(pinger.calls, [])

    def test_icmp_errors_are_reported(self) -> None:
        def failing(*_args):
            raise PermissionError(1, "Operation not permitted")
        devices, _ = monitor(failing)
        devices.check()
        state = devices.state()
        self.assertEqual(state["status"], "error")
        self.assertIn("ICMP failed", state["message"])


class IcmpTest(unittest.TestCase):
    def test_echo_request_checksum(self) -> None:
        self.assertEqual(_checksum(_echo_request(7)), 0)

    def test_loopback_answers(self) -> None:
        try:
            replies = icmp_ping(["127.0.0.1"], "127.0.0.1", 1.0, 3)
        except PermissionError:
            self.skipTest("datagram ICMP sockets are not allowed here")
        self.assertIn("127.0.0.1", replies)

    def test_arp_table_complete_entries_only(self) -> None:
        import tempfile
        with tempfile.NamedTemporaryFile("w", delete=False) as table:
            table.write("IP address HW type Flags HW address Mask Device\n"
                        "2.0.0.20 0x1 0x2 00:2c:0d:11:30:23 * eth0\n"
                        "2.0.0.201 0x1 0x0 00:00:00:00:00:00 * eth0\n")
        self.assertEqual(read_arp(table.name), {"2.0.0.20": "00:2c:0d:11:30:23"})
        self.assertEqual(read_arp("/nonexistent/arp"), {})


class DevicesApiTest(unittest.TestCase):
    def test_get_devices(self) -> None:
        import tempfile
        from pathlib import Path
        from tests.test_control import CONFIG
        pinger = FakePinger()
        pinger.answering = {"2.0.0.201"}
        devices, _ = monitor(pinger)
        devices.check()
        with tempfile.TemporaryDirectory() as directory:
            from moon_observe_backend.effects import default_preset
            path = Path(directory) / "preset.json"
            path.write_text(json.dumps(default_preset("center-out-sine")), encoding="utf-8")
            store = PresetStore(path, 156)
            with make_server(store, CONFIG, 0, device_monitor=devices) as server:
                worker = Thread(target=server.serve_forever, daemon=True)
                worker.start()
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{server.server_address[1]}/api/devices") as response:
                        body = json.loads(response.read())
                finally:
                    server.shutdown()
        self.assertEqual((body["online"], body["total"]), (1, 4))
        self.assertNotIn("missed", body["devices"][0])


if __name__ == "__main__":
    unittest.main()
