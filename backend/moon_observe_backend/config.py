"""Minimal TOML configuration for Art-Net outputs, spinner hardware and optional weather."""

from __future__ import annotations

import ipaddress
import json
import math
from pathlib import Path
import tomllib
from typing import Any

from .dmx import COLOR_CHANNELS, DMX_CHANNELS, GROUPS, WHITE_MODES
from .fixture_effects import fixture_geometry, parse_preset_document
from .hardware import CHANNELS_PER_PIXEL, COLOR_ORDERS, default_motor_channel, packet_sizes
from .modbus import BAUDRATES
from .brightness_walk import fixture_neighbors

MAX_PIXELS = 2048
MAX_UNITS = 64
MAX_UNIVERSES_PER_TARGET = 8
# [hardware]、[motor] 整段或個別欄位都可省略；預設值與參考系統逐 byte 相同。
# Both sections and each of their fields are optional; the defaults reproduce the reference payload.
DEFAULT_HARDWARE = {"color_order": "RGB", "brightness": 1.0, "channels_per_universe": 510, "pixel_rotation": 0}
# [wind]：風速計（測試讀取）與 Open-Meteo 風的座標。 / The anemometer (test read) and the Open-Meteo wind location.
WIND_FIELDS = ("port", "baudrate", "address", "timeout_seconds", "latitude", "longitude", "openmeteo_minutes")


def _ipv4(value: Any, name: str) -> str:
    if not isinstance(value, str):
        raise ValueError(f"{name} must be an IPv4 address")
    try:
        address = ipaddress.IPv4Address(value)
    except ipaddress.AddressValueError:
        raise ValueError(f"{name} must be an IPv4 address") from None
    if address.is_multicast or address.is_unspecified:
        raise ValueError(f"{name} must be a unicast IPv4 address")
    return str(address)


def _integer(value: Any, name: str, minimum: int, maximum: int) -> int:
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f"{name} must be an integer in [{minimum}, {maximum}]")
    return value


def _coordinate(value: Any, name: str, minimum: float, maximum: float) -> float:
    if type(value) not in (int, float) or not math.isfinite(value) or not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}")
    return float(value)


def _hardware(raw: Any, pixels: int) -> dict[str, Any]:
    if not isinstance(raw, dict) or set(raw) - set(DEFAULT_HARDWARE):
        raise ValueError("unknown hardware config field")
    color_order = raw.get("color_order", DEFAULT_HARDWARE["color_order"])
    if color_order not in COLOR_ORDERS:
        raise ValueError(f"hardware.color_order must be one of {', '.join(COLOR_ORDERS)}")
    channels = _integer(raw.get("channels_per_universe", DEFAULT_HARDWARE["channels_per_universe"]),
                        "hardware.channels_per_universe", CHANNELS_PER_PIXEL, 510)
    if channels % CHANNELS_PER_PIXEL:
        # 一顆燈的三個通道不可跨 universe（與 WLED 相同）。 / A pixel never straddles two universes (as WLED).
        raise ValueError(f"hardware.channels_per_universe must be a multiple of {CHANNELS_PER_PIXEL}")
    return {
        "color_order": color_order,
        "brightness": _coordinate(raw.get("brightness", DEFAULT_HARDWARE["brightness"]), "hardware.brightness", 0, 1),
        "channels_per_universe": channels,
        # 實體第 i 顆顯示效果的第 (i + rotation) mod pixels 顆。 / Physical LED i shows effect pixel (i + rotation) % pixels.
        "pixel_rotation": _integer(raw.get("pixel_rotation", DEFAULT_HARDWARE["pixel_rotation"]),
                                   "hardware.pixel_rotation", 0, pixels - 1),
    }


def _motor(raw: Any, pixels: int, channels_per_universe: int, unit_count: int) -> dict[str, Any]:
    if not isinstance(raw, dict) or set(raw) - {"channel", "restart_delay_seconds", "start_interval_seconds", "start_groups"}:
        raise ValueError("unknown motor config field")
    led_channels = pixels * CHANNELS_PER_PIXEL
    channel = _integer(raw.get("channel", default_motor_channel(pixels)), "motor.channel",
                       led_channels + 1, MAX_UNIVERSES_PER_TARGET * channels_per_universe)
    result: dict[str, Any] = {"channel": channel}
    if "restart_delay_seconds" in raw:
        # 停止後多久才送啟動（XIAO 緩停中收到的啟動會被忽略，見 motor.py）。 / Hold a start this long after a stop.
        result["restart_delay_seconds"] = float(_coordinate(raw["restart_delay_seconds"],
                                                            "motor.restart_delay_seconds", 0, 120))
    if "start_interval_seconds" in raw:
        # 啟動分區：每隔這麼久放行一組。 / Release one start group per this many seconds.
        result["start_interval_seconds"] = float(_coordinate(raw["start_interval_seconds"],
                                                             "motor.start_interval_seconds", 0, 10))
    if "start_groups" in raw:
        # [[motor.start_groups]] name = "…", units = [3, 4]：依序啟動的組（控箱）。 / Start groups, in start order.
        groups = raw["start_groups"]
        if not isinstance(groups, list) or len(groups) > unit_count:
            raise ValueError(f"motor.start_groups must be a list of at most {unit_count} groups")
        seen: set[int] = set()
        result["start_groups"] = []
        for index, group in enumerate(groups):
            label = f"motor.start_groups[{index}]"
            if not isinstance(group, dict) or "units" not in group or set(group) - {"name", "units"}:
                raise ValueError(f"{label} requires units (optional: name)")
            units = group["units"]
            if not isinstance(units, list) or not units:
                raise ValueError(f"{label}.units must list unit ids")
            for unit in units:
                _integer(unit, f"{label}.units", 1, unit_count)
                if unit in seen:
                    raise ValueError(f"{label}.units: unit {unit} is already in another start group")
                seen.add(unit)
            name = _name(group["name"], f"{label}.name") if "name" in group else str(index + 1)
            result["start_groups"].append({"name": name, "units": list(units)})
    return result


def _name(value: Any, name: str) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= 40:
        raise ValueError(f"{name} must be 1..40 characters")
    return value


def _table_list(value: Any, name: str, maximum: int) -> list[dict[str, Any]]:
    if not isinstance(value, list) or len(value) > maximum or not all(isinstance(entry, dict) for entry in value):
        raise ValueError(f"{name} must list at most {maximum} tables")
    return value


def _dmx_profile(entry: dict[str, Any], name: str) -> dict[str, Any]:
    if not {"name", "channels"} <= set(entry) or set(entry) - {"name", "channels", "white", "brightness", "static"}:
        raise ValueError(f"{name} requires name and channels (optional: white, brightness, static)")
    channels = entry["channels"]
    if not isinstance(channels, list) or not 1 <= len(channels) <= 32 \
            or not all(isinstance(channel, str) and channel for channel in channels) or len(set(channels)) != len(channels):
        raise ValueError(f"{name}.channels must list 1..32 distinct channel names")
    if not {"r", "g", "b"} <= set(channels):
        raise ValueError(f"{name}.channels must include r, g and b")
    static = entry.get("static", {})
    if not isinstance(static, dict) or set(static) & set(COLOR_CHANNELS):
        raise ValueError(f"{name}.static must map non-colour channels to values")
    others = set(channels) - set(COLOR_CHANNELS)
    if set(static) != others:
        # 非顏色通道（dimmer、strobe…）都要給固定值，避免燈具停在未知狀態。
        # Every non-colour channel (dimmer, strobe, ...) needs a fixed value so fixtures never sit in an unknown mode.
        raise ValueError(f"{name}.static must give a value for exactly: {', '.join(sorted(others)) or '(none)'}")
    white = entry.get("white", "min" if "w" in channels else "none")
    if white not in WHITE_MODES:
        raise ValueError(f"{name}.white must be one of {', '.join(WHITE_MODES)}")
    if white == "min" and "w" not in channels:
        raise ValueError(f"{name}.white = \"min\" needs a w channel")
    return {
        "channels": tuple(channels),
        "white": white,
        "brightness": _coordinate(entry.get("brightness", 1.0), f"{name}.brightness", 0, 1),
        "static": {key: _integer(value, f"{name}.static.{key}", 0, 255) for key, value in static.items()},
    }


def _dmx(raw: Any, spinner_pairs: set[tuple[str, int]]) -> dict[str, Any]:
    """[dmx]: fixture profiles, Art-Net -> DMX node universes, and the patch (where each fixture sits)."""
    if not isinstance(raw, dict) or set(raw) - {"profiles", "nodes", "patch"}:
        raise ValueError("unknown dmx config field")
    profiles: dict[str, dict[str, Any]] = {}
    for index, entry in enumerate(_table_list(raw.get("profiles", []), "dmx.profiles", 16)):
        label = f"dmx.profiles[{index}]"
        profile = _dmx_profile(entry, label)
        key = _name(entry["name"], f"{label}.name")
        if key in profiles:
            raise ValueError(f"dmx profile name {key!r} repeats")
        profiles[key] = profile
    nodes: list[dict[str, Any]] = []
    node_index: dict[str, int] = {}
    for index, entry in enumerate(_table_list(raw.get("nodes", []), "dmx.nodes", 32)):
        label = f"dmx.nodes[{index}]"
        if set(entry) != {"name", "ip", "universe"}:
            raise ValueError(f"{label} requires name, ip and universe")
        node = {
            "name": _name(entry["name"], f"{label}.name"),
            "ip": _ipv4(entry["ip"], f"{label}.ip"),
            "universe": _integer(entry["universe"], f"{label}.universe", 0, 32767),
        }
        if node["name"] in node_index:
            raise ValueError(f"dmx node name {node['name']!r} repeats")
        if any((node["ip"], node["universe"]) == (other["ip"], other["universe"]) for other in nodes):
            raise ValueError(f"{label} repeats another node's IP/universe")
        if (node["ip"], node["universe"]) in spinner_pairs:
            raise ValueError(f"{label} IP/universe is already used by a spinner")
        node_index[node["name"]] = len(nodes)
        nodes.append(node)
    fixtures: dict[str, list[dict[str, Any]]] = {group: [] for group in GROUPS}
    used: dict[int, list[tuple[int, int, str]]] = {index: [] for index in range(len(nodes))}
    for index, entry in enumerate(_table_list(raw.get("patch", []), "dmx.patch", 64)):
        label = f"dmx.patch[{index}]"
        required = {"group", "first_id", "count", "profile", "node", "address"}
        if not required <= set(entry) or set(entry) - required - {"address_step"}:
            raise ValueError(f"{label} requires {', '.join(sorted(required))} (optional: address_step)")
        group = entry["group"]
        if group not in GROUPS:
            raise ValueError(f"{label}.group must be one of {', '.join(GROUPS)}")
        profile_name = entry["profile"]
        if profile_name not in profiles:
            raise ValueError(f"{label}.profile {profile_name!r} is not a dmx profile")
        if entry["node"] not in node_index:
            raise ValueError(f"{label}.node {entry['node']!r} is not a dmx node")
        width = len(profiles[profile_name]["channels"])
        first_id = _integer(entry["first_id"], f"{label}.first_id", 1, 999)
        count = _integer(entry["count"], f"{label}.count", 1, DMX_CHANNELS)
        address = _integer(entry["address"], f"{label}.address", 1, DMX_CHANNELS)
        # 預設每顆接續前一顆（位址間隔 = 通道數）。 / By default each fixture follows the previous one.
        step = _integer(entry.get("address_step", width), f"{label}.address_step", 1, DMX_CHANNELS)
        node = node_index[entry["node"]]
        for offset in range(count):
            fixture_id = first_id + offset
            start = address + offset * step
            end = start + width - 1
            if end > DMX_CHANNELS:
                raise ValueError(f"{group} {fixture_id} channels {start}-{end} exceed {DMX_CHANNELS}")
            for other_start, other_end, other in used[node]:
                if start <= other_end and other_start <= end:
                    raise ValueError(f"{group} {fixture_id} channels {start}-{end} overlap {other} "
                                     f"on dmx node {nodes[node]['name']!r}")
            if any(fixture["id"] == fixture_id for fixture in fixtures[group]):
                raise ValueError(f"{group} id {fixture_id} repeats")
            used[node].append((start, end, f"{group} {fixture_id}"))
            fixtures[group].append({"id": fixture_id, "profile": profile_name, "node": node, "address": start})
    for group in GROUPS:
        fixtures[group].sort(key=lambda fixture: fixture["id"])
    return {"profiles": profiles, "nodes": nodes, "fixtures": fixtures}


LAYOUT_SCHEMA_VERSION = 1
LAYOUT_AXES = ("x", "y", "z")
LAYOUT_LIMIT_CM = 100_000


def _position(value: Any, name: str) -> dict[str, float]:
    if not isinstance(value, dict) or not value or set(value) - set(LAYOUT_AXES):
        raise ValueError(f"{name} must have some of x, y, z")
    return {axis: _coordinate(entry, f"{name}.{axis}", -LAYOUT_LIMIT_CM, LAYOUT_LIMIT_CM) for axis, entry in value.items()}


MAX_POLES = 200
DEFAULT_RPM = 190  # 轉燈實際轉速；前端 DEFAULT_SETTINGS.rpm 相同 / spinner speed, same as the frontend default
ARM_REACH_CM = 120  # 與前端 site/layout.ts 相同 / same as the frontend site/layout.ts


def _nearest_pole(position: dict[str, float] | None, poles: list[dict[str, float]]) -> float:
    """Index of the nearest pole in plan within ARM_REACH_CM, else math.inf."""
    pole, best = math.inf, float(ARM_REACH_CM)
    if position is not None and "x" in position and "y" in position:
        for index, candidate in enumerate(poles):
            distance = math.hypot(candidate["x"] - position["x"], candidate["y"] - position["y"])
            if distance <= best:
                pole, best = index, distance
    return pole


def fixture_poles(fixtures: list[dict[str, float] | None], poles: list[dict[str, float]]) -> list[tuple[int, int]]:
    """(pole rank, order on the pole low to high) per DMX fixture for pole-rise (frontend fixturePoles).

    Each fixture belongs to the nearest pole in plan within ARM_REACH_CM; poles holding fixtures are ranked in
    layout order, and fixtures without a pole each form their own after them, by index.
    球燈的柱子：歸屬最近的柱子，有燈具的柱子依配置順序編號；沒有柱子的各自成一根排最後。"""
    owners = [_nearest_pole(position, poles) for position in fixtures]
    used = sorted({owner for owner in owners if owner != math.inf})
    result: list[tuple[int, int]] = [(0, 0)] * len(fixtures)
    for rank, pole in enumerate(used):
        members = sorted((((fixtures[index] or {}).get("z", 0.0), index) for index, owner in enumerate(owners) if owner == pole))
        for step, (_, index) in enumerate(members):
            result[index] = (rank, step)
    loose = [index for index, owner in enumerate(owners) if owner == math.inf]
    for order, index in enumerate(loose):
        result[index] = (len(used) + order, 0)
    return result


def pillar_ranks(spinners: list[dict[str, float] | None], poles: list[dict[str, float]]) -> list[int]:
    """Each unit's rank by pillar for pillar-fill (frontend pillarRanks).

    A spinner belongs to the nearest pole in plan within ARM_REACH_CM; units sort by (pole order in the layout,
    height z, unit). Spinners without a pole or position come last, by unit.
    依柱子的順序：每台轉燈歸屬平面上最近（ARM_REACH_CM 內）的柱子，依（柱子順序、高度、編號）排序；沒有柱子的排最後。
    """
    keys = []
    for unit, position in enumerate(spinners):
        pole = _nearest_pole(position, poles)
        z = 0.0 if pole == math.inf or position is None else position.get("z", 0.0)
        keys.append((pole, z, unit))
    ranks = [0] * len(spinners)
    for rank, (_, _, unit) in enumerate(sorted(keys)):
        ranks[unit] = rank
    return ranks


def _layout(path: Path, unit_count: int, fixtures: dict[str, list[dict[str, Any]]] | None,
            ) -> tuple[list[dict[str, float] | None], dict[str, list[dict[str, float] | None]], list[dict[str, float]]]:
    """Scene positions (cm) from the layout JSON: spinners by unit id, DMX fixtures by group and id.

    {"schemaVersion": 1,
     "spinners": {"1": {"x": 961, "y": 118, "z": 565}, ...},      # z = spinner centre
     "fixtures": {"ball": {"1": {"x": 961, "y": 202, "z": 340}, ...}, "wash": {...}},
     "poles": [{"x": 961, "y": 169, "z": 1000}, ...]}                 # z = pole top (scene only)
    Origin: inner corner of the left wall and the front wall; x along the long wall, y towards the back
    wall, z above the floor. Any of x / y / z may be left out; for fixture effects an axis missing on any
    fixture of a group falls back to fixture order. Returns positions in unit order and in each group's
    fixture order (None where missing), and the poles (x, y, top z all required; only drawn by the frontend).
    場景座標（cm）：轉燈依 unit 編號、DMX 燈具依群組與編號；x/y/z 可缺。燈桿 x/y/z（頂端）皆必填，只供前端繪製。
    """
    with path.open("r", encoding="utf-8") as stream:
        raw = json.load(stream)
    if not isinstance(raw, dict) or raw.get("schemaVersion") != LAYOUT_SCHEMA_VERSION \
            or set(raw) - {"schemaVersion", "spinners", "fixtures", "poles"}:
        raise ValueError("layout must contain schemaVersion 1 (optional: spinners, fixtures, poles)")
    pole_entries = raw.get("poles", [])
    if not isinstance(pole_entries, list) or len(pole_entries) > MAX_POLES:
        raise ValueError(f"layout poles must list at most {MAX_POLES} positions")
    poles = []
    for index, entry in enumerate(pole_entries):
        position = _position(entry, f"layout pole {index + 1}")
        if set(position) != set(LAYOUT_AXES):
            raise ValueError(f"layout pole {index + 1} needs x, y and z (top)")
        poles.append(position)
    spinner_entries = raw.get("spinners", {})
    if not isinstance(spinner_entries, dict):
        raise ValueError("layout spinners must map unit ids to positions")
    # 超過 unit_count 的轉燈忽略（例如只接一台測試時）。 / Units beyond unit_count are ignored (e.g. a one-unit bench test).
    unknown = sorted(set(spinner_entries) - {str(unit) for unit in range(1, MAX_UNITS + 1)}, key=lambda key: (len(key), key))
    if unknown:
        raise ValueError(f"layout spinner ids {', '.join(unknown)} are not units 1..{MAX_UNITS}")
    spinners = [
        _position(spinner_entries[str(unit)], f"layout spinner {unit}") if str(unit) in spinner_entries else None
        for unit in range(1, unit_count + 1)
    ]
    entries = raw.get("fixtures", {})
    if not isinstance(entries, dict) or set(entries) - set(GROUPS):
        raise ValueError(f"layout fixtures must be keyed by group ({', '.join(GROUPS)})")
    if fixtures is None:
        return spinners, {}, poles  # 沒有 [dmx]：不用燈具座標。 / No [dmx]: fixture positions are unused.
    positions: dict[str, list[dict[str, float] | None]] = {}
    for group in GROUPS:
        by_id = entries.get(group, {})
        if not isinstance(by_id, dict):
            raise ValueError(f"layout {group} must map fixture ids to positions")
        # patch 沒有的編號忽略（layout 描述整個現場，設定可以只接一部分）；不是正整數的編號才報錯。
        # Ids missing from the patch are ignored (the layout covers the whole site; a config may patch only part).
        bad = sorted((key for key in by_id if not (key.isdigit() and key[0] != "0")), key=lambda key: (len(key), key))
        if bad:
            raise ValueError(f"layout {group} ids {', '.join(bad)} are not fixture ids 1, 2, ...")
        known = {str(fixture["id"]) for fixture in fixtures[group]}
        parsed = {key: _position(position, f"layout {group} {key}") for key, position in by_id.items() if key in known}
        positions[group] = [parsed.get(str(fixture["id"])) for fixture in fixtures[group]]
    return spinners, positions, poles


def _file_name(value: Any, name: str) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(f"{name} must name a JSON file")
    return value


def load_config(path: str | Path) -> tuple[dict[str, Any], dict[str, Any]]:
    """Load host/network settings from TOML and EffectPreset v2 from JSON."""
    config_path = Path(path).resolve()
    with config_path.open("rb") as stream:
        raw = tomllib.load(stream)
    sections = set(raw)
    if not {"artnet", "render"} <= sections or sections - {"artnet", "render", "hardware", "motor", "dmx", "weather", "audio", "wind"} \
            or not isinstance(raw["artnet"], dict) or not isinstance(raw["render"], dict):
        raise ValueError("config requires [artnet] and [render] sections (optional: [hardware], [motor], [dmx], [weather], [audio], [wind])")
    artnet = raw["artnet"]
    render = raw["render"]
    if set(artnet) - {"ip", "universe", "source_ip", "targets"} or set(render) - {"preset", "sequence", "fps", "rpm", "pixels", "unit_id", "unit_count", "layout"}:
        raise ValueError("unknown config field")
    source_ip = _ipv4(artnet["source_ip"], "artnet.source_ip") if "source_ip" in artnet else None
    fps = _integer(render.get("fps", 40), "render.fps", 1, 120)
    rpm = _integer(render.get("rpm", DEFAULT_RPM), "render.rpm", 0, 10000)
    pixels = _integer(render.get("pixels", 156), "render.pixels", 1, MAX_PIXELS)
    unit_count = _integer(render.get("unit_count", 9), "render.unit_count", 1, MAX_UNITS)
    unit_id = _integer(render.get("unit_id", 1), "render.unit_id", 1, unit_count)
    hardware = _hardware(raw.get("hardware", {}), pixels)
    if pixels * CHANNELS_PER_PIXEL >= MAX_UNIVERSES_PER_TARGET * hardware["channels_per_universe"]:
        raise ValueError(f"render.pixels needs more than {MAX_UNIVERSES_PER_TARGET} universes per unit")
    motor = _motor(raw.get("motor", {}), pixels, hardware["channels_per_universe"], unit_count)
    sizes = packet_sizes(pixels, motor["channel"], hardware["channels_per_universe"])

    if "targets" in artnet:
        if "ip" in artnet or "universe" in artnet or not isinstance(artnet["targets"], list) or not artnet["targets"]:
            raise ValueError("artnet.targets must replace ip/universe and contain at least one target")
        targets = []
        for index, target in enumerate(artnet["targets"]):
            if not isinstance(target, dict) or set(target) != {"unit_id", "ip", "universe"}:
                raise ValueError("each artnet target requires unit_id, ip and universe")
            targets.append({
                "unit_id": _integer(target["unit_id"], f"artnet.targets[{index}].unit_id", 1, unit_count),
                "ip": _ipv4(target["ip"], f"artnet.targets[{index}].ip"),
                "universe": _integer(target["universe"], f"artnet.targets[{index}].universe", 0, 32767),
            })
        if len({target["unit_id"] for target in targets}) != len(targets):
            raise ValueError("artnet target unit_id values must be unique")
    else:
        targets = [{
            "unit_id": unit_id, "ip": _ipv4(artnet.get("ip"), "artnet.ip"),
            "universe": _integer(artnet.get("universe", 0), "artnet.universe", 0, 32767),
        }]
    # 每台從 universe 起連續使用 len(sizes) 個 universe（WLED 的多 universe 慣例）。
    # Each unit uses len(sizes) consecutive universes from its first one (WLED multi-universe convention).
    for index, target in enumerate(targets):
        target["universes"] = [target["universe"] + offset for offset in range(len(sizes))]
        if target["universes"][-1] > 32767:
            raise ValueError(f"artnet target {index} universes exceed 32767")
    pairs = [(target["ip"], universe) for target in targets for universe in target["universes"]]
    if len(set(pairs)) != len(pairs):
        raise ValueError("artnet target IP/universe pairs must be unique (each unit uses "
                         f"{len(sizes)} consecutive universe(s))")
    dmx = _dmx(raw["dmx"], set(pairs)) if "dmx" in raw else None
    if "layout" in render:
        spinner_positions, fixture_positions, poles = _layout(
            (config_path.parent / _file_name(render["layout"], "render.layout")).resolve(),
            unit_count, dmx["fixtures"] if dmx is not None else None)
    else:
        spinner_positions = [None] * unit_count
        poles = []
        fixture_positions = {group: [None] * len(fixtures) for group, fixtures in dmx["fixtures"].items()} if dmx else {}
    if dmx is not None:
        dmx["positions"] = fixture_positions
        # 每顆的 (高度, x, y)，群組內 0..1；給球燈／洗牆燈效果。 / Per-fixture (height, x, y) within the group, 0..1.
        dmx["geometry"] = {group: fixture_geometry(positions) for group, positions in dmx["positions"].items()}
        dmx["poles"] = {group: fixture_poles(positions, poles) for group, positions in dmx["positions"].items()}
        # 鄰近順序（亮度漫遊；依 layout 實際位置）。 / Neighbour order (brightness-walk; real layout positions).
        dmx["neighbors"] = {group: fixture_neighbors(positions) for group, positions in dmx["positions"].items()}

    weather = None
    if "weather" in raw:
        entry = raw["weather"]
        if not isinstance(entry, dict) or set(entry) - {"latitude", "longitude", "interval_minutes", "cloud_step", "palette", "visits"}:
            raise ValueError("unknown weather config field")
        raw_visits = entry.get("visits", [])
        if not isinstance(raw_visits, list) or len(raw_visits) > 24:
            raise ValueError("weather.visits must list at most 24 locations")
        visits = []
        for index, visit in enumerate(raw_visits):
            if not isinstance(visit, dict) or set(visit) != {"name", "latitude", "longitude"}:
                raise ValueError(f"weather.visits[{index}] requires name, latitude and longitude")
            name = visit["name"]
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 40:
                raise ValueError(f"weather.visits[{index}].name must be 1..40 characters")
            visits.append({
                "name": name.strip(),
                "latitude": _coordinate(visit["latitude"], f"weather.visits[{index}].latitude", -90, 90),
                "longitude": _coordinate(visit["longitude"], f"weather.visits[{index}].longitude", -180, 180),
            })
        weather = {
            "latitude": _coordinate(entry.get("latitude"), "weather.latitude", -90, 90),
            "longitude": _coordinate(entry.get("longitude"), "weather.longitude", -180, 180),
            "interval_minutes": _integer(entry.get("interval_minutes", 15), "weather.interval_minutes", 1, 1440),
            "cloud_step": _integer(entry.get("cloud_step", 6), "weather.cloud_step", 4, 8),
            "palette_path": str((config_path.parent / _file_name(entry.get("palette", "palette.json"), "weather.palette")).resolve()),
            "visits": visits,
        }

    audio = None
    if "audio" in raw:
        entry = raw["audio"]
        if not isinstance(entry, dict) or set(entry) - {"device", "directory", "calibration", "buffer_ms"}:
            raise ValueError("unknown audio config field")
        device = entry.get("device", "")
        if not isinstance(device, str) or len(device) > 100:
            raise ValueError("audio.device must be a device name (empty = system default)")
        directory = entry.get("directory", "audio")
        if not isinstance(directory, str) or not directory:
            raise ValueError("audio.directory must name a directory")
        # 音效卡緩衝：演出計算忙時音訊 callback 可能要等 GIL，緩衝太小會斷音。燈光跟音效卡實際播出時間，加大不影響同步。
        # Sound card buffer: a busy output loop can keep the audio callback waiting for the GIL; too small a
        # buffer then drops out. The lights follow the DAC time, so a larger buffer keeps them in sync.
        buffer_ms = entry.get("buffer_ms", 100)
        if type(buffer_ms) is not int or not 10 <= buffer_ms <= 1000:
            raise ValueError("audio.buffer_ms must be an integer 10..1000")
        audio = {
            "device": device,
            "buffer_seconds": buffer_ms / 1000,
            "directory": str((config_path.parent / directory).resolve()),
            "calibration_path": str((config_path.parent / _file_name(
                entry.get("calibration", "audio-calibration.json"), "audio.calibration")).resolve()),
        }

    wind = None
    # Open-Meteo 的風（待機風流的風力來源）：[wind] 的 latitude／longitude，沒有就用 [weather] 的座標；都沒有就不抓。
    # Open-Meteo wind (a wind source of standby wind-flow): [wind] latitude / longitude, else [weather]'s; else none.
    wind_openmeteo = None
    if weather is not None:
        wind_openmeteo = {"latitude": weather["latitude"], "longitude": weather["longitude"], "interval_minutes": 10}
    if "wind" in raw:
        # 風速計（RS485 Modbus，經 LoRa DTU）。目前只用在「風力」分頁的測試讀取。
        # The anemometer (RS485 Modbus through the LoRa DTU); for now only the wind tab's test read uses it.
        entry = raw["wind"]
        if not isinstance(entry, dict) or set(entry) - set(WIND_FIELDS):
            raise ValueError(f"unknown wind config field ({', '.join(WIND_FIELDS)})")
        if ("latitude" in entry) != ("longitude" in entry):
            raise ValueError("wind.latitude and wind.longitude go together")
        if "latitude" in entry:
            wind_openmeteo = {
                "latitude": _coordinate(entry["latitude"], "wind.latitude", -90, 90),
                "longitude": _coordinate(entry["longitude"], "wind.longitude", -180, 180),
                "interval_minutes": 10,
            }
        if wind_openmeteo is not None:
            wind_openmeteo["interval_minutes"] = _integer(
                entry.get("openmeteo_minutes", 10), "wind.openmeteo_minutes", 5, 120)
        elif "openmeteo_minutes" in entry:
            raise ValueError("wind.openmeteo_minutes needs wind.latitude / longitude (or [weather])")
        port = entry.get("port", "")
        if not isinstance(port, str) or len(port) > 200:
            raise ValueError("wind.port must be a serial device path")
        baudrate = entry.get("baudrate", 9600)
        if type(baudrate) is not int or baudrate not in BAUDRATES:
            raise ValueError(f"wind.baudrate must be one of {', '.join(map(str, BAUDRATES))}")
        timeout = entry.get("timeout_seconds", 2.0)
        if type(timeout) not in (int, float) or not 0.1 <= timeout <= 10:
            raise ValueError("wind.timeout_seconds must be 0.1..10")
        wind = {
            "port": port, "baudrate": baudrate,
            "address": _integer(entry.get("address", 1), "wind.address", 1, 247),
            "timeout_seconds": float(timeout),
        }

    preset_name = render.get("preset")
    if not isinstance(preset_name, str) or not preset_name:
        raise ValueError("render.preset must name a JSON file")
    preset_path = (config_path.parent / preset_name).resolve()
    sequence_name = render.get("sequence", "sequence.json")
    if not isinstance(sequence_name, str) or not sequence_name:
        raise ValueError("render.sequence must name a JSON file")
    sequence_path = (config_path.parent / sequence_name).resolve()
    with preset_path.open("r", encoding="utf-8") as stream:
        document = parse_preset_document(json.load(stream), pixels)
    if "spinner" not in document:
        raise ValueError("render.preset must include a spinner preset")
    preset = document["spinner"]
    config = {
        "ip": targets[0]["ip"],
        "source_ip": source_ip,
        "universe": targets[0]["universe"],
        "targets": targets,
        "weather": weather,
        "audio": audio,
        "wind": wind,
        "wind_openmeteo": wind_openmeteo,
        "fps": fps,
        "rpm": rpm,
        "pixels": pixels,
        "hardware": hardware,
        "motor": motor,
        "packet_sizes": sizes,
        "dmx": dmx,
        "spinner_positions": spinner_positions,
        "poles": poles,
        "pillar_ranks": pillar_ranks(spinner_positions, poles),
        # 中心擴散的水平流動：轉燈在全部轉燈範圍內的平面位置 (x, y)，同球燈的 fixture_geometry。
        # center-out-sine's horizontal flow: each spinner's plan position (x, y), as the balls' fixture_geometry.
        "spinner_flow": [(x, y) for _, x, y in fixture_geometry(spinner_positions)],
        "unit_id": targets[0]["unit_id"],
        "unit_count": unit_count,
        "preset_path": str(preset_path),
        "sequence_path": str(sequence_path),
    }
    return config, preset
