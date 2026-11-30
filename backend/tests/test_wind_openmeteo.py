import json
import tempfile
import unittest
from pathlib import Path
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from moon_observe_backend.config import load_config
from moon_observe_backend.control import PresetStore, make_server
from moon_observe_backend.wind import (
    DEFAULT_CALIBRATION, GROUPS, OPENMETEO_STALE_SECONDS, OpenMeteoWind, WindStandby, default_preset, flow_from,
)
from test_output_dmx import load


class Clock:
    def __init__(self):
        self.now = 100.0

    def __call__(self):
        return self.now


class FakeFetch:
    def __init__(self, speed=5.0, direction=270.0, gust=9.0):
        self.reply = {"time": "2026-11-30T14:00", "wind_speed_10m": speed, "wind_direction_10m": direction,
                      "wind_gusts_10m": gust}
        self.calls = []

    def __call__(self, latitude, longitude):
        self.calls.append((latitude, longitude))
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply


def openmeteo(fetch, clock, logs=None):
    return OpenMeteoWind(24.9, 121.3, 10, fetch=fetch, clock=clock, wall=lambda: 1_700_000_000.0,
                         log=(logs.append if logs is not None else lambda _line: None))


class FlowFromTests(unittest.TestCase):
    def test_site_direction_from_the_meteorological_bearing(self):
        # +x 朝正北時：+y 朝西（上視圖逆時針）。北風往南吹 = −x；西風往東吹 = −y。
        # +x due north: +y points west (counter-clockwise in the plan view). A north wind blows to −x, a west wind to −y.
        self.assertEqual(180, flow_from(0, 0))
        self.assertEqual(270, flow_from(270, 0))
        self.assertEqual(90, flow_from(90, 0))
        # +x 朝東（90°）：西風往東吹 = +x。 / +x due east: a west wind blows along +x.
        self.assertEqual(0, flow_from(270, 90))
        self.assertEqual(90, flow_from(180, 90))  # 南風往北吹，北 = +y / a south wind blows north = +y


class OpenMeteoWindTests(unittest.TestCase):
    def test_fetch_keeps_the_last_data_and_goes_stale(self):
        clock, fetch, logs = Clock(), FakeFetch(), []
        source = openmeteo(fetch, clock, logs)
        self.assertIsNone(source.current())
        source.refresh()
        self.assertEqual((5.0, 270.0), source.current())
        self.assertEqual((24.9, 121.3), fetch.calls[0])
        snapshot = source.snapshot()
        self.assertEqual((9.0, "2026-11-30T14:00", True, None), (snapshot["gustMs"], snapshot["observedAt"],
                                                                   snapshot["fresh"], snapshot["error"]))
        fetch.reply = OSError("network is unreachable")
        source.refresh()
        source.refresh()
        self.assertEqual((5.0, 270.0), source.current())          # 失敗沿用上一筆 / a failure keeps the last data
        self.assertIn("unreachable", source.snapshot()["error"])
        self.assertEqual(1, sum("failed" in line for line in logs))  # 連續失敗只記一次 / logged once
        clock.now += OPENMETEO_STALE_SECONDS + 1
        self.assertIsNone(source.current())
        self.assertFalse(source.snapshot()["fresh"])
        self.assertEqual(5.0, source.snapshot()["speedMs"])

    def test_invalid_replies_are_errors(self):
        clock = Clock()
        for reply in ({"wind_speed_10m": -1, "wind_direction_10m": 0}, {"wind_speed_10m": 3},
                      {"wind_speed_10m": "3", "wind_direction_10m": 0}, ValueError("bad json")):
            fetch = FakeFetch()
            fetch.reply = reply
            source = openmeteo(fetch, clock)
            source.refresh()
            with self.subTest(reply=reply):
                self.assertIsNone(source.current())
                self.assertIsNotNone(source.snapshot()["error"])


class WindSourceTests(unittest.TestCase):
    def standby(self, clock, fetch=None, path=None):
        source = openmeteo(fetch or FakeFetch(), clock)
        wind = WindStandby(path, clock=clock, openmeteo=source, log=lambda _line: None)
        wind.apply_target({"speedMs": 1.0, "flowDeg": 45.0, "smoothingSeconds": 0.0, "gustiness": 0.0})
        return wind, source

    def test_open_meteo_drives_the_wind_scaled_and_turned_to_the_site(self):
        clock = Clock()
        wind, source = self.standby(clock)
        self.assertEqual("openmeteo", wind.state()["source"])
        self.assertEqual("test", wind.state()["using"])           # 還沒有資料 / no data yet
        source.refresh()
        wind.apply_calibration({"northDeg": 90, "openmeteoScale": 0.5})
        state = wind.state()
        self.assertEqual("openmeteo", state["using"])
        self.assertEqual({"speedMs": 2.5, "flowDeg": 0.0, "smoothingSeconds": 0.0, "gustiness": 0.0}, state["effective"])
        self.assertEqual((2.5, 0.0), (state["openmeteo"]["scaledSpeedMs"], state["openmeteo"]["flowDeg"]))
        wind.set_standby({"enabled": True})
        clock.now += 0.1
        wind.frame()
        self.assertAlmostEqual(2.5, wind.state()["wind"]["speedMs"])
        # 切到測試風。 / Switch to the test wind.
        state = wind.set_source({"source": "test"})
        self.assertEqual(("test", "test", 1.0), (state["source"], state["using"], state["effective"]["speedMs"]))
        clock.now += 0.1
        wind.frame()
        self.assertAlmostEqual(1.0, wind.state()["wind"]["speedMs"])

    def test_stale_data_falls_back_to_the_test_wind(self):
        clock = Clock()
        wind, source = self.standby(clock)
        source.refresh()
        self.assertEqual("openmeteo", wind.state()["using"])
        clock.now += OPENMETEO_STALE_SECONDS + 1
        self.assertEqual(("openmeteo", "test"), (wind.state()["source"], wind.state()["using"]))

    def test_without_open_meteo_only_the_test_wind(self):
        wind = WindStandby(clock=Clock())
        state = wind.state()
        self.assertEqual(("test", "test", None), (state["source"], state["using"], state["openmeteo"]))
        with self.assertRaises(ValueError):
            wind.set_source({"source": "openmeteo"})

    def test_source_and_calibration_persist_and_old_files_load(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "wind-standby.json"
            clock = Clock()
            wind, _ = self.standby(clock, path=path)
            wind.set_source({"source": "test"})
            wind.apply_calibration({"northDeg": 360, "openmeteoScale": 0.8})
            again, _ = self.standby(clock, path=path)
            self.assertEqual(("test", {"northDeg": 0.0, "openmeteoScale": 0.8}),
                             (again.state()["source"], again.state()["calibration"]))
            # rc.22 的檔案：沒有 source、calibration。 / An rc.22 file: no source or calibration.
            path.write_text(json.dumps({"schemaVersion": 1, "presets": {group: default_preset(group) for group in GROUPS},
                                        "target": {"speedMs": 4, "flowDeg": 0, "smoothingSeconds": 2, "gustiness": 0}}),
                            encoding="utf-8")
            old = WindStandby(path, clock=clock, openmeteo=openmeteo(FakeFetch(), clock))
            self.assertIsNone(old.warning)
            self.assertEqual(("openmeteo", DEFAULT_CALIBRATION), (old.state()["source"], old.state()["calibration"]))

    def test_bad_settings_are_refused(self):
        wind, _ = self.standby(Clock())
        for bad in ({"northDeg": 10}, {"northDeg": -1, "openmeteoScale": 1}, {"northDeg": 0, "openmeteoScale": 5}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                wind.apply_calibration(bad)
        for bad in ({"source": "hw"}, {}, {"source": "test", "x": 1}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                wind.set_source(bad)


class ConfigTests(unittest.TestCase):
    def test_coordinates_from_wind_or_weather(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            load(root)
            path = root / "config.toml"
            base = path.read_text(encoding="utf-8")
            self.assertIsNone(load_config(path)[0]["wind_openmeteo"])
            path.write_text(base + '[weather]\nlatitude = 25.0\nlongitude = 121.5\n', encoding="utf-8")
            self.assertEqual({"latitude": 25.0, "longitude": 121.5, "interval_minutes": 10},
                             load_config(path)[0]["wind_openmeteo"])
            path.write_text(base + '[weather]\nlatitude = 25.0\nlongitude = 121.5\n'
                            '[wind]\nlatitude = 24.9\nlongitude = 121.3\nopenmeteo_minutes = 15\n', encoding="utf-8")
            config = load_config(path)[0]
            self.assertEqual({"latitude": 24.9, "longitude": 121.3, "interval_minutes": 15}, config["wind_openmeteo"])
            self.assertNotIn("latitude", config["wind"])            # 風速計設定不變 / the anemometer settings stay
            for extra in ('latitude = 24.9\n', 'openmeteo_minutes = 15\n',
                          'latitude = 24.9\nlongitude = 121.3\nopenmeteo_minutes = 1\n', 'latitude = 99\nlongitude = 0\n'):
                path.write_text(base + '[wind]\n' + extra, encoding="utf-8")
                with self.subTest(extra=extra), self.assertRaises(ValueError):
                    load_config(path)


class ApiTests(unittest.TestCase):
    def test_source_and_calibration_routes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config, _ = load(root)
            store = PresetStore(root / "preset.json", 129)
            clock = Clock()
            source = openmeteo(FakeFetch(), clock)
            source.refresh()
            wind = WindStandby(root / "wind-standby.json", clock=clock, openmeteo=source, log=lambda _line: None)
            with make_server(store, config, 0, wind_standby=wind) as server:
                worker = Thread(target=server.serve_forever, daemon=True)
                worker.start()
                base = f"http://127.0.0.1:{server.server_address[1]}"

                def call(method, path, body=None):
                    data = None if body is None else json.dumps(body).encode()
                    request = Request(base + path, data, {"Content-Type": "application/json"}, method=method)
                    with urlopen(request) as response:
                        return json.load(response)

                try:
                    state = call("GET", "/api/wind")
                    self.assertEqual(("openmeteo", "openmeteo", 5.0), (state["source"], state["using"],
                                                                      state["openmeteo"]["speedMs"]))
                    self.assertEqual("test", call("PUT", "/api/wind/source", {"source": "test"})["using"])
                    state = call("PUT", "/api/wind/calibration", {"northDeg": 90, "openmeteoScale": 1})
                    self.assertEqual(0.0, state["openmeteo"]["flowDeg"])
                    for path, bad in (("/api/wind/source", {"source": "hw"}),
                                      ("/api/wind/calibration", {"northDeg": 0})):
                        with self.subTest(path=path), self.assertRaises(HTTPError) as caught:
                            call("PUT", path, bad)
                        self.assertEqual(422, caught.exception.code)
                finally:
                    server.shutdown()
                    worker.join()


if __name__ == "__main__":
    unittest.main()
