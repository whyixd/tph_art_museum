import hashlib
import math
import json
import unittest
from pathlib import Path

from moon_observe_backend.effects import EffectContext, axis_change_weight, completion_frames, default_preset, preset_for_unit, preset_to_json, same_on_every_unit, sample_effect, unit_palette_position, validate_preset, variable_parameters
from moon_observe_backend.renderer import render_frame, rgb_bytes

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "effects_v2.json"


class DefaultFitTests(unittest.TestCase):
    def test_defaults_fit_129_leds(self):
        preset = validate_preset(default_preset("periodic-leds", 129), 129)
        self.assertEqual((12, 10), (preset["parameters"]["litCount"], preset["parameters"]["darkGap"]))
        with self.assertRaisesRegex(ValueError, "exceed ledCount"):
            validate_preset(default_preset("periodic-leds"), 129)   # the reference default does not fit
        for effect_id in default_preset.__globals__["EFFECT_IDS"]:
            validate_preset(default_preset(effect_id, 129), 129)


class EffectParityTests(unittest.TestCase):
    def test_world_upper_third_gates_full_half_strip_by_phase(self) -> None:
        preset = validate_preset(default_preset("world-upper-half"))

        def lit_indices(projection: float) -> list[int]:
            return [index for index in range(156) if any(sample_effect(
                preset,
                EffectContext(0, 40, index, 156, unit_phase_projection=projection),
            ))]

        self.assertEqual([], lit_indices(0.5))
        self.assertEqual(list(range(78)), lit_indices(0.51))
        self.assertEqual(list(range(78, 156)), lit_indices(-0.51))
        self.assertEqual([], lit_indices(0))

        unit = {"unitId": 1, "logicalPixelCount": 156, "frameOffset": 0,
                "virtualPhaseRadians": -1.5707963267948966}
        self.assertEqual(78, sum(any(pixel) for pixel in render_frame(preset, unit, 0)))

        def brightness(index: int) -> float:
            return sample_effect(preset, EffectContext(0, 40, index, 156))[0]

        self.assertEqual(1.0, brightness(0))
        self.assertEqual(1.0, brightness(50))
        self.assertGreater(brightness(65), brightness(72))
        self.assertGreater(brightness(72), brightness(77))
        self.assertGreater(brightness(77), 0)
        self.assertEqual(0, brightness(78))

    def test_frontend_golden_vectors(self) -> None:
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8-sig"))
        presets = [validate_preset(preset) for preset in fixture["presets"]]
        self.assertEqual(29, len({preset["effectId"] for preset in presets}))
        self.assertEqual(1044, len(fixture["samples"]))
        for sample in fixture["samples"]:
            data = sample["context"]
            context = EffectContext(
                controller_frame=data["controllerFrame"],
                controller_fps=fixture["controllerFps"],
                led_index=data["ledIndex"],
                led_count=fixture["ledCount"],
                unit_index=data["unitIndex"],
                unit_count=9,
                global_controller_frame=data["globalControllerFrame"],
                unit_relative_y=data["unitRelativeY"],
                unit_phase_projection=data["unitPhaseProjection"],
            )
            actual = sample_effect(presets[sample["presetIndex"]], context)
            for channel, value in zip(("r", "g", "b"), actual):
                self.assertAlmostEqual(
                    sample["expected"][channel], value, places=10,
                    msg=f"{presets[sample['presetIndex']]['effectId']} {data} {channel}",
                )

    def test_frontend_full_frame_bytes(self) -> None:
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8-sig"))
        presets = [validate_preset(preset) for preset in fixture["presets"]]
        self.assertEqual(2088, len(fixture["frames"]))
        for case in fixture["frames"]:
            preset = presets[case["presetIndex"]]
            pixels = [
                sample_effect(
                    preset,
                    EffectContext(
                        controller_frame=case["controllerFrame"],
                        controller_fps=40,
                        led_index=led_index,
                        led_count=156,
                        unit_index=case["unitIndex"],
                        unit_count=9,
                        global_controller_frame=case["globalFrame"],
                        unit_relative_y=(led_index - 77.5) / 77.5,
                    ),
                )
                for led_index in range(156)
            ]
            digest = hashlib.sha256(rgb_bytes(pixels)).hexdigest()
            self.assertEqual(case["sha256"], digest, msg=str(case))
    def test_preset_rejects_invalid_color_and_parameter(self) -> None:
        preset = default_preset("periodic-leds")
        preset["parameters"]["darkGap"] = 155
        with self.assertRaises(ValueError):
            validate_preset(preset)

        preset = default_preset("random-leds")
        preset["parameters"].update({"holdFrames": 2, "minHoldFrames": 3})
        with self.assertRaises(ValueError):
            validate_preset(preset)
        preset = default_preset("center-out-sine")
        preset["color"] = {"mode": "gradient", "axis": "strip", "colors": [{"r": 1, "g": 0, "b": 0}]}
        with self.assertRaises(ValueError):
            validate_preset(preset)
        preset = default_preset("center-out-sine")
        preset["color"] = {"mode": "solid", "color": {"r": float("nan"), "g": 0, "b": 0}}
        with self.assertRaises(ValueError):
            validate_preset(preset)

    def test_random_leds_distance_duration_and_equal_mode(self) -> None:
        preset = default_preset("random-leds")
        preset["parameters"].update({
            "litCount": 156, "holdFrames": 8, "durationMode": 1, "minHoldFrames": 1,
        })
        normalized = validate_preset(preset)

        def lit(frame: int, index: int) -> bool:
            return any(sample_effect(normalized, EffectContext(frame, 40, index, 156)))

        self.assertTrue(lit(0, 0))
        self.assertFalse(lit(1, 0))
        self.assertTrue(lit(7, 77))
        self.assertTrue(lit(8, 0))

        normalized["parameters"]["durationMode"] = 0
        self.assertTrue(lit(7, 0))

    def test_single_unit_rgb_frame(self) -> None:
        preset = validate_preset(default_preset("random-leds"))
        frame = render_frame(preset, {"unitId": 1, "logicalPixelCount": 156, "frameOffset": 0}, 4)
        self.assertEqual(156, len(frame))
        self.assertEqual(468, len(rgb_bytes(frame)))
        self.assertEqual(12, sum(any(channel > 0 for channel in pixel) for pixel in frame))

    def test_sine_swell_cycle_and_depth_limits(self) -> None:
        preset = validate_preset(default_preset("sine-swell"))
        # Matches the frontend completion: ceil(40 FPS / 0.3 Hz).
        self.assertEqual(134, completion_frames(preset, 40, 9))
        preset = default_preset("sine-swell")
        preset["parameters"]["depth"] = 0.05
        with self.assertRaises(ValueError):
            validate_preset(preset)

    def test_reverse_tide_cycle_is_whole_frames_and_seamless(self) -> None:
        for speed_hz, hold_seconds in ((0.25, 0.5), (0.3, 0.7), (0.05, 0), (1, 3), (0.35, 1.3)):
            preset = default_preset("reverse-tide")
            preset["parameters"].update({"speedHz": speed_hz, "holdSeconds": hold_seconds})
            normalized = validate_preset(preset)
            cycle = completion_frames(normalized, 40, 9)

            def strip(frame: int) -> list:
                return [sample_effect(normalized, EffectContext(frame, 40, index, 101)) for index in range(101)]

            # 一輪結尾與下一輪開頭相同 / The next cycle starts exactly like the first.
            self.assertEqual(strip(0), strip(cycle))
            if hold_seconds > 0:
                self.assertEqual(0, max(max(pixel) for pixel in strip(cycle - 1)))
        self.assertEqual(292, completion_frames(validate_preset(default_preset("reverse-tide")), 40, 9))

    def test_unit_axis_gives_each_unit_one_solid_color(self) -> None:
        preset = default_preset("color-breathing")
        preset["color"] = {"mode": "gradient", "axis": "unit",
                           "colors": [{"r": 1, "g": 0, "b": 0}, {"r": 0, "g": 0, "b": 1}]}
        normalized = validate_preset(preset)

        def unit_frame(unit_id: int, **kwargs) -> list:
            # Frame 0 of color-breathing is full brightness on every LED.
            return render_frame(normalized, {"unitId": unit_id, "logicalPixelCount": 12, "frameOffset": 0}, 0, **kwargs)

        expected = [(1 - i / 8, 0.0, i / 8) for i in range(9)]
        for unit_id in range(1, 10):
            frame = unit_frame(unit_id)
            self.assertEqual(1, len(set(frame)))
            for actual, wanted in zip(frame[0], expected[unit_id - 1]):
                self.assertAlmostEqual(wanted, actual)
        self.assertEqual({(1.0, 0.0, 0.0)}, set(unit_frame(1, unit_count=1)))

        # Weather colors keep the effect's per-unit choice; other axes follow the palette.
        weather = {"axis": "radius", "colors": [{"r": 0, "g": 1, "b": 0}, {"r": 1, "g": 1, "b": 1}]}
        self.assertEqual({(1.0, 1.0, 1.0)}, set(unit_frame(9, color_override=weather)))
        normalized["color"] = {**normalized["color"], "axis": "strip"}
        self.assertEqual(2, len(set(unit_frame(9, color_override=weather)[:2])))

        preset["color"]["axis"] = "diagonal"
        with self.assertRaises(ValueError):
            validate_preset(preset)

    def test_random_fill_accelerates_and_skips_palette_colors(self):
        preset = validate_preset(default_preset("random-fill"))
        self.assertEqual(68 * 40, completion_frames(preset, 40, 9))

        def lit(frame: int, unit: int = 0) -> int:
            return sum(any(sample_effect(preset, EffectContext(frame, 40, led, 156, unit, 9))) for led in range(156))

        # Dark at the start; 156 * (t / 60 s)^2 LEDs lit, so the second half lights far more than the first.
        self.assertEqual((0, 0, 1), (lit(0), lit(191), lit(192)))
        self.assertEqual((39, 156), (lit(30 * 40), lit(60 * 40)))
        self.assertEqual(0, lit(68 * 40 - 1))
        self.assertEqual(0, lit(68 * 40))

        self.assertEqual([0, 4, 8, 3, 7, 2, 6, 1, 5], [round(unit_palette_position(unit, 9) * 8) for unit in range(9)])
        self.assertEqual(0.0, unit_palette_position(0, 1))
        unit = {"unitId": 2, "logicalPixelCount": 156, "frameOffset": 0}
        weather = {"axis": "radius", "colors": [{"r": 1, "g": 0, "b": 0}, {"r": 0, "g": 0, "b": 1}]}
        # Unit 2 sits at palette position 4/8 on any axis, including the weather palette's.
        self.assertEqual({(0.5, 0.0, 0.5)}, set(render_frame(preset, unit, 61 * 40, color_override=weather)))

    def test_random_fill_staggers_unit_starts(self):
        self.assertEqual(0, validate_preset(default_preset("random-fill"))["parameters"]["staggerSeconds"])
        preset = default_preset("random-fill")
        preset["parameters"].update(fillSeconds=5, acceleration=1, holdSeconds=1, fadeOutSeconds=0, staggerSeconds=2)
        preset = validate_preset(preset)
        self.assertEqual(8 * 40, completion_frames(preset, 40, 9))

        def lit(frame: int, unit: int) -> int:
            return sum(any(sample_effect(preset, EffectContext(frame, 40, led, 156, unit, 9))) for led in range(156))

        def delays(loop: int) -> list[int]:
            result = []
            for unit in range(9):
                frame = loop * 320
                while lit(frame, unit) == 0:
                    frame += 1
                result.append(frame - loop * 320 - 200 // 156)
            return result

        first = delays(0)
        self.assertEqual([0, 10, 20, 30, 40, 50, 60, 70, 80], sorted(first))
        self.assertNotEqual(first, delays(1))
        leader = first.index(0)
        self.assertEqual((156, 0, 0), (lit(239, leader), lit(240, leader), lit(319, leader)))
        self.assertNotIn("staggerSeconds", variable_parameters("random-fill"))

    def test_center_out_sine_keeps_a_minimum_level(self):
        preset = validate_preset(default_preset("center-out-sine"))
        self.assertEqual(0.3, preset["parameters"]["minLevel"])
        levels = [max(sample_effect(preset, EffectContext(frame, 40, led, 129))) for frame in range(115) for led in range(0, 129, 4)]
        self.assertGreaterEqual(min(levels), 0.3 - 1e-9)
        self.assertAlmostEqual(1.0, max(levels), places=2)

    def test_full_on_fades_out_once(self):
        def at(frame: int, **parameters) -> float:
            raw = default_preset("full-on")
            raw["parameters"].update(parameters)
            return sample_effect(validate_preset(raw), EffectContext(frame, 40, 10, 129))[0]

        self.assertEqual([1.0, 1.0], [at(0), at(40000)])
        self.assertIsNone(completion_frames(validate_preset(default_preset("full-on")), 40, 9))
        self.assertEqual(1.0, at(39, holdSeconds=1, fadeOutSeconds=2))
        self.assertAlmostEqual(0.5, at(79, holdSeconds=1, fadeOutSeconds=2), places=12)
        self.assertEqual(0.0, at(119, holdSeconds=1, fadeOutSeconds=2))
        self.assertEqual(0.0, at(4000, holdSeconds=1, fadeOutSeconds=2))

    def test_wave_split_matches_frontend_with_layout_positions(self):
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8-sig"))["wavePositions"]
        presets = [validate_preset(preset) for preset in fixture["presets"]]
        self.assertEqual(24, len(fixture["positions"]))
        self.assertEqual(3 * 4 * 24 * 7, len(fixture["samples"]))
        lit_split = 0
        for sample in fixture["samples"]:
            context = EffectContext(sample["frame"], 40, sample["ledIndex"], 129, sample["unitIndex"], 24, sample["frame"],
                                    unit_position=fixture["positions"][sample["unitIndex"]])
            actual = sample_effect(presets[sample["presetIndex"]], context, sample["frame"])
            expected = sample["expected"]
            for channel, key in enumerate(("r", "g", "b")):
                self.assertAlmostEqual(expected[key], actual[channel], places=12, msg=sample)
            lit_split += expected["r"] != expected["b"]
        self.assertGreater(lit_split, 0)

    def test_color_roam_matches_frontend_with_layout_positions(self):
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8-sig"))["roamPositions"]
        presets = [validate_preset(preset) for preset in fixture["presets"]]
        positions = fixture["positions"]
        self.assertEqual(24, len(positions))
        self.assertEqual(3 * 7 * 24 * 2, len(fixture["samples"]))
        for sample in fixture["samples"]:
            context = EffectContext(sample["frame"], 40, sample["ledIndex"], 129, sample["unitIndex"], 24, sample["frame"],
                                    unit_positions=positions)
            actual = sample_effect(presets[sample["presetIndex"]], context, sample["frame"])
            for channel, key in enumerate(("r", "g", "b")):
                self.assertAlmostEqual(sample["expected"][key], actual[channel], places=12, msg=sample)

    def test_color_roam_moves_smoothly_and_seeks_consistently(self):
        from moon_observe_backend import color_roam

        positions = json.loads(FIXTURE.read_text(encoding="utf-8-sig"))["roamPositions"]["positions"]
        preset = validate_preset(default_preset("color-roam"))
        self.assertEqual((), variable_parameters("color-roam"))
        p = preset["parameters"]
        # 每段 4 秒 × 24 台。 / 4 s per step × 24 units.
        self.assertEqual(160 * 24, completion_frames(preset, 40, 24))

        def strengths(frame: int) -> list[float]:
            return [color_roam.color_roam_strength(p, frame, 40, unit, 24, positions) for unit in range(24)]

        # 每段開頭起點正好在一台上（那台是 A），其他依距離漸層；下一台是最近的三台之一。
        # At each step start the roamer sits on one unit (pure A); the next is one of the three nearest not just visited.
        layout = color_roam.roam_layout(positions, 24)
        visited: list[int] = []
        for step in range(40):
            values = strengths(step * 160)
            current = values.index(max(values))
            self.assertEqual(1.0, values[current])
            if visited:
                recent = visited[-3:-1]
                self.assertIn(current, [other for other in layout.neighbors[visited[-1]] if other not in recent][:3])
                self.assertNotIn(current, visited[-3:])
            visited.append(current)
        # 連續移動：相鄰影格的變化很小（不瞬移）。 / Continuous: neighbouring frames differ only a little (no jumps).
        last = strengths(0)
        for frame in range(1, 160 * 12):
            now = strengths(frame)
            self.assertLess(max(abs(a - b) for a, b in zip(now, last)), 0.05, frame)
            last = now
        # 跳著看與從頭走一致（跨過檢查點）。 / Seeking matches walking from the start (across checkpoints).
        fast = {**p, "stepSeconds": 0.5}
        far = [color_roam.color_roam_strength(fast, 20 * 1000 + 7, 40, unit, 24, positions) for unit in range(24)]
        color_roam._WALKS.clear()
        for frame in range(0, 20 * 1000, 20 * 200):
            color_roam.color_roam_strength(fast, frame, 40, 0, 24, positions)
        self.assertEqual(far, [color_roam.color_roam_strength(fast, 20 * 1000 + 7, 40, unit, 24, positions)
                               for unit in range(24)])

    def test_flash_fade_attacks_quickly_then_fades_slowly(self):
        preset = validate_preset(default_preset("flash-fade"))
        # 0.15 s 亮起、3 s 淡出、1 s 全暗：6 + 120 + 40 影格。 / 0.15 s attack, 3 s fade, 1 s dark: 6 + 120 + 40 frames.
        self.assertEqual(166, completion_frames(preset, 40, 24))

        def level(frame: int, unit: int = 3) -> float:
            return sample_effect(preset, EffectContext(frame, 40, 20, 129, unit, 24))[0]

        self.assertAlmostEqual(1 / 6, level(0))
        self.assertEqual(1.0, level(6))
        self.assertAlmostEqual((1 - 60 / 120) ** 2, level(66))  # 平方：一半時間剩 1/4 / squared: a quarter at half way
        self.assertEqual(0.0, level(126))
        self.assertEqual(0.0, level(165))
        self.assertAlmostEqual(1 / 6, level(166))
        self.assertEqual([level(30, unit) for unit in range(24)], [level(30)] * 24)
        linear = validate_preset({**default_preset("flash-fade"),
                                  "parameters": {"attackSeconds": 0, "decaySeconds": 3, "curve": 0, "gapSeconds": 0}})
        self.assertEqual(1.0, sample_effect(linear, EffectContext(0, 40, 20, 129, 0, 24))[0])
        self.assertAlmostEqual(0.5, sample_effect(linear, EffectContext(60, 40, 20, 129, 0, 24))[0])
        self.assertEqual(1.0, sample_effect(linear, EffectContext(120, 40, 20, 129, 0, 24))[0])

    def test_falling_rings_born_at_the_top_and_falling(self):
        raw = default_preset("falling-rings")
        self.assertEqual(1, raw["parameters"]["acceleration"])  # 預設等速持續落下 / constant speed by default
        preset = validate_preset({**raw, "parameters": {**raw["parameters"], "acceleration": 2},
                                  "color": {"mode": "solid", "color": {"r": 1, "g": 1, "b": 1}}})
        # 加速程度 2，落下 100 影格、每 32 影格生成一個。 / A 100-frame fall, a ring every 32 frames.
        self.assertEqual(32, completion_frames(preset, 40, 24))

        def level(frame: int, led: int, unit: int = 0) -> float:
            return sample_effect(preset, EffectContext(frame, 40, led, 129, unit, 24))[0]

        self.assertEqual([1, 1, 1], [level(0, led) for led in range(63, 66)])
        self.assertEqual(1, level(0, round(64 - 0.32 ** 2 * 64)))  # 上一個環（連續不斷） / the previous ring (endless)
        self.assertEqual((1.0, 1.0, 0.0), (level(50, 48), level(50, 80), level(50, 46)))  # (0.5)^2 = 1/4
        self.assertAlmostEqual((1 - 3.5 / 12) ** 2, level(50, 53))
        self.assertEqual((1.0, 1.0), (level(100, 0), level(100, 128)))
        self.assertEqual([level(77, 40, unit) for unit in range(24)], [level(77, 40)] * 24)
        per_ring = validate_preset({**raw, "parameters": preset["parameters"], "color": {"mode": "gradient", "axis": "radius",
                                    "colors": [{"r": 1, "g": 0, "b": 0}, {"r": 0, "g": 1, "b": 0}]}})
        self.assertEqual((1, 0, 0), sample_effect(per_ring, EffectContext(50, 40, 48, 129, 0, 24)))
        # 一輪是每個顏色各一個環，之後畫面完全相同。 / One cycle is one ring per colour; then the picture repeats.
        self.assertEqual(64, completion_frames(per_ring, 40, 24))
        self.assertEqual([sample_effect(per_ring, EffectContext(17, 40, led, 129, 0, 24)) for led in range(129)],
                         [sample_effect(per_ring, EffectContext(17 + 64, 40, led, 129, 0, 24)) for led in range(129)])
        self.assertEqual(0, sample_effect(per_ring, EffectContext(50, 40, 64, 129, 0, 24))[0])  # 第 1 個環 / ring 1

    def test_color_roam_colours_b_to_a_and_solid_is_dark_away(self):
        positions = json.loads(FIXTURE.read_text(encoding="utf-8-sig"))["roamPositions"]["positions"]
        preset = validate_preset(default_preset("color-roam"))
        colors = preset["color"]["colors"]
        rgb = [sample_effect(preset, EffectContext(0, 40, 5, 129, unit, 24, 0, unit_positions=positions))
               for unit in range(24)]
        self.assertIn(colors[-1], rgb)   # 起點那台 A / the roamer's unit is A
        self.assertIn(colors[0], rgb)    # 遠處 B / far units are B
        solid = validate_preset({**default_preset("color-roam"), "color": {"mode": "solid", "color": {"r": 1, "g": 1, "b": 1}}})
        levels = [sample_effect(solid, EffectContext(0, 40, 5, 129, unit, 24, 0, unit_positions=positions))[0]
                  for unit in range(24)]
        self.assertEqual(1.0, max(levels))
        self.assertEqual(0.0, min(levels))

    def test_center_out_flow_matches_frontend_with_layout_positions(self):
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8-sig"))["flowPositions"]
        presets = [validate_preset(preset) for preset in fixture["presets"]]
        self.assertEqual(4 * 4 * 24 * 4, len(fixture["samples"]))
        self.assertEqual(fixture["completions"], [completion_frames(preset, 40, 24) for preset in presets])
        for sample in fixture["samples"]:
            position = fixture["positions"][sample["unitIndex"]]
            context = EffectContext(sample["frame"], 40, sample["ledIndex"], 129, sample["unitIndex"], 24, sample["frame"],
                                    unit_flow=(position["x"], position["y"]))
            actual = sample_effect(presets[sample["presetIndex"]], context, sample["frame"])
            for channel, key in enumerate(("r", "g", "b")):
                self.assertAlmostEqual(sample["expected"][key], actual[channel], places=12, msg=sample)

    def test_center_out_flow_moves_colours_across_spinners(self):
        raw = default_preset("center-out-sine")
        raw["color"] = {"mode": "gradient", "axis": "radius", "colors": [{"r": 1, "g": 0, "b": 0}, {"r": 0, "g": 0, "b": 1}]}
        raw["parameters"].update(horizontalFlow=1, flowDepth=0, minLevel=0.9, flowSpeedHz=0.5)
        preset = validate_preset(raw)

        def colour(frame: int, x: float) -> tuple[float, ...]:
            return sample_effect(preset, EffectContext(frame, 40, 64, 129, 0, 24, unit_flow=(x, 0.3)))

        top = colour(0, 0.25)
        # Half a second later (a quarter turn at 0.5 turns/s) the colour at x = 0.5 is the one x = 0.25 had at the start.
        later = colour(20, 0.5)
        self.assertAlmostEqual(top[0] / top[2], later[0] / later[2], places=9)
        self.assertNotAlmostEqual(colour(0, 0.25)[0], colour(0, 0.5)[0])
        # Off: the same picture on every unit, and the output loop may share it; on: it may not.
        self.assertTrue(same_on_every_unit(validate_preset(default_preset("center-out-sine")), False))
        self.assertFalse(same_on_every_unit(preset, False))

    def test_wave_split_colours_by_height(self):
        raw = default_preset("wave-split")
        raw["parameters"].update(amplitudeMeters=0, foamCm=0, softnessCm=0, levelMeters=5)
        preset = validate_preset(raw)

        def colour(z: float, led: int) -> tuple[float, ...]:
            rgb = sample_effect(preset, EffectContext(0, 40, led, 129, 0, 24, unit_position={"x": 1000, "y": 0, "z": z}))
            return tuple(round(channel, 9) for channel in rgb)

        # A flat surface at 5 m: a spinner centred at 5 m is amber at the top LED (64) and blue at the bottom (0).
        self.assertEqual((1.0, 0.55, 0.15), colour(500, 64))
        self.assertEqual((0.0, 0.3, 1.0), colour(500, 0))
        self.assertEqual((1.0, 0.55, 0.15), colour(600, 0))  # wholly above the water
        self.assertEqual((0.0, 0.3, 1.0), colour(400, 64))   # wholly below
        raw["parameters"].update(foamCm=10)
        foamy = validate_preset(raw)
        # The LED at the waterline (LED 32 sits level with the centre) is white foam.
        self.assertEqual((1.0, 1.0, 1.0), sample_effect(foamy, EffectContext(0, 40, 32, 129, 0, 24,
                                                                             unit_position={"x": 1000, "y": 0, "z": 500 - 35 * math.cos(math.pi * 0.5)})))

    def test_color_alternate_switches_colours_every_interval(self):
        preset = validate_preset(default_preset("color-alternate"))
        self.assertEqual(16, completion_frames(preset, 40, 9))

        def at(target, frame: int) -> tuple[float, ...]:
            return sample_effect(target, EffectContext(frame, 40, 30, 129, 2, 9))

        self.assertEqual([(1.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 0.35, 1.0), (1.0, 0.0, 0.0)],
                         [at(preset, frame) for frame in (0, 7, 8, 16)])
        raw = default_preset("color-alternate")
        raw["parameters"]["intervalFrames"] = 1
        self.assertEqual([1.0, 0.0, 1.0, 0.0], [at(validate_preset(raw), frame)[0] for frame in range(4)])
        raw["color"] = {"mode": "solid", "color": {"r": 0, "g": 1, "b": 0}}
        solid = validate_preset(raw)
        self.assertEqual([(0.0, 1.0, 0.0), (0.0, 0.0, 0.0)], [at(solid, 0), at(solid, 1)])

    def test_moving_rings_cross_with_their_own_colours(self):
        raw = default_preset("moving-rings")
        self.assertEqual("gradient", raw["color"]["mode"])
        raw["parameters"] = {"speedHz": 0.25, "ringCount": 2}
        raw["color"] = {"mode": "gradient", "axis": "radius", "colors": [{"r": 1, "g": 0, "b": 0}, {"r": 0, "g": 0, "b": 1}]}
        preset = validate_preset(raw)

        def strip(frame: int) -> list[tuple[float, ...]]:
            return [sample_effect(preset, EffectContext(frame, 40, led, 101)) for led in range(101)]

        # At 1.5 s both rings meet at 0.854 and their colours add; before and after they are apart.
        self.assertTrue(any(color[0] > 0 and color[2] > 0 for color in strip(60)))
        self.assertFalse(any(color[0] > 0 and color[2] > 0 for color in strip(20)))
        # One ring reaches the top (LED 50) at 3 s.
        raw["parameters"]["ringCount"] = 1
        single = validate_preset(raw)
        self.assertEqual((1.0, 0.0, 0.0), sample_effect(single, EffectContext(120, 40, 50, 101)))

    def test_pillar_fill_lights_units_in_rank_order(self):
        preset = validate_preset(default_preset("pillar-fill"))
        self.assertEqual(312, completion_frames(preset, 40, 9))

        def level(frame: int, unit: int, rank: int | None = None) -> float:
            return sample_effect(preset, EffectContext(frame, 40, 10, 129, unit, 9, unit_rank=rank))[0]

        self.assertAlmostEqual(1 / 12, level(0, 0), places=12)
        self.assertEqual(1.0, level(11, 0))
        self.assertEqual(0.0, level(19, 1))
        self.assertEqual(0.0, level(20, 1, 5))
        self.assertEqual(1.0, level(111, 1, 5))
        self.assertEqual(1.0, level(250, 4))
        self.assertTrue(0 < level(260, 4) < 1)
        self.assertEqual(0.0, level(300, 4))
        self.assertEqual((), variable_parameters("pillar-fill"))
        raw = default_preset("pillar-fill")
        raw["parameters"]["acceleration"] = 2
        fast = validate_preset(raw)

        def start(rank: int) -> int:
            frame = 0
            while sample_effect(fast, EffectContext(frame, 40, 10, 129, 0, 9, unit_rank=rank))[0] == 0:
                frame += 1
            return frame

        self.assertEqual([0, 57, 80, 98, 113, 126, 139, 150, 160], [start(rank) for rank in range(9)])

    def test_sequential_center_fill_from_both_ends(self):
        raw = default_preset("sequential-center-fill")
        raw["parameters"] = {"expansionSeconds": 1, "holdSeconds": 0, "fromBothEnds": 1}
        preset = validate_preset(raw)
        # 24 units in 12 stages of 1 s: (12 - 1) × 1 + 1 s at 40 FPS, plus one frame.
        self.assertEqual(481, completion_frames(preset, 40, 24))
        self.assertEqual(201, completion_frames(preset, 40, 9))   # 5 stages, the middle unit alone

        def outer(frame: int, unit: int, units: int = 24) -> float:
            # The outermost LED is the last to light in a stage.
            return sample_effect(preset, EffectContext(frame, 40, 0, 129, unit, units, global_controller_frame=frame))[0]

        # Stage 0 (units 1 and 24) fills during the first second, then stays lit; stage 1 is 2 and 23.
        self.assertEqual(0.0, outer(20, 1))
        self.assertTrue(0 < sample_effect(preset, EffectContext(20, 40, 64, 129, 0, 24, global_controller_frame=20))[0])
        self.assertEqual([1.0, 1.0], [outer(41, 0), outer(41, 23)])
        self.assertEqual([0.0, 0.0, 0.0], [outer(41, 1), outer(41, 22), outer(41, 2)])
        self.assertEqual([1.0, 1.0], [outer(81, 1), outer(81, 22)])
        self.assertEqual([1.0, 1.0, 0.0], [outer(441, 10), outer(441, 13), outer(441, 11)])
        self.assertEqual(1.0, outer(481, 11))
        self.assertEqual(0.0, outer(161, 4, 9))
        self.assertEqual(1.0, outer(201, 4, 9))
        # 預設仍從 1 號開始。 / The default still starts from unit 1.
        default = validate_preset(default_preset("sequential-center-fill"))
        self.assertEqual(0.0, default["parameters"]["fromBothEnds"])
        self.assertEqual(0.0, sample_effect(default, EffectContext(10, 40, 64, 129, 23, 24, global_controller_frame=10))[0])

    def test_unit_random_fill_lights_every_unit_once_in_a_fresh_order(self):
        preset = validate_preset(default_preset("unit-random-fill"))
        # Step 1.5 s, fade in 4 s, hold 5 s, fade out 3 s, dark 1 s at 40 FPS, 24 units: 23 × 60 + 160 + 200 + 120 + 40.
        cycle = completion_frames(preset, 40, 24)
        self.assertEqual(1900, cycle)
        self.assertEqual((), variable_parameters("unit-random-fill"))

        def level(frame: int, unit: int) -> float:
            return sample_effect(preset, EffectContext(frame, 40, 10, 129, unit, 24))[0]

        orders = []
        for round_index in range(3):
            base = round_index * cycle
            starts = {}
            for unit in range(24):
                frame = base
                while level(frame, unit) == 0:
                    frame += 1
                starts[unit] = frame - base
                # 淡入 4 秒後全亮並保持到淡出。 / Fully lit after the 4 s fade in, until the fade out.
                self.assertAlmostEqual(1 / 160, level(frame, unit), places=12)
                self.assertEqual(1.0, level(frame + 159, unit))
                self.assertEqual(1.0, level(base + 1739, unit))
                self.assertEqual(0.0, level(base + cycle - 1, unit))
            # 每台各一次、每 1.5 秒一台。 / One unit every 1.5 s, each once.
            self.assertEqual(list(range(0, 1381, 60)), sorted(starts.values()))
            order = sorted(range(24), key=starts.get)
            # 重疊：第 3 台開始時，前兩台都還在淡入。 / Overlap: when the third starts the first two still brighten.
            third = base + starts[order[2]]
            self.assertTrue(all(0 < level(third, unit) < 1 for unit in order[:3]))
            orders.append(order)
        self.assertNotEqual(orders[0], orders[1])
        self.assertNotEqual(orders[1], orders[2])
        # 不看柱子順序（unit_rank）。 / The pillar rank does not matter.
        self.assertEqual(sample_effect(preset, EffectContext(500, 40, 10, 129, 3, 24)),
                         sample_effect(preset, EffectContext(500, 40, 10, 129, 3, 24, unit_rank=20)))

    def test_firework_rise_meteor(self):
        preset = validate_preset(default_preset("firework-rise"))
        self.assertEqual(100, completion_frames(preset, 40, 9))

        def levels(frame: int, **parameters) -> list[float]:
            raw = default_preset("firework-rise")
            raw["parameters"].update(parameters)
            target = validate_preset(raw)
            return [sample_effect(target, EffectContext(frame, 40, led, 129, 0, 9))[0] for led in range(129)]

        start = levels(0)
        self.assertEqual([1.0, 1.0, 0.0], [start[0], start[128], start[64]])
        mid = levels(30)
        self.assertEqual([1.0, 1.0], [mid[32], mid[96]])
        self.assertEqual({0.0}, set(mid[36:93]))
        self.assertTrue(0 < mid[20] < 1)
        self.assertTrue(0 < levels(70)[64] < 1)
        self.assertEqual(1.0, levels(100)[0])
        even = levels(55, randomness=0)[:52]
        self.assertEqual(sorted(even), even)
        broken = levels(55, randomness=1)[:52]
        self.assertNotEqual(sorted(broken), broken)
        self.assertEqual([1.0, 0.0], [levels(0, direction=1)[64], levels(0, direction=1)[0]])

    def test_two_tone_trail_base_colour_and_moving_dot(self):
        preset = validate_preset(default_preset("two-tone-trail"))
        self.assertEqual(160, completion_frames(preset, 40, 9))

        def colours(frame: int) -> list[tuple[float, ...]]:
            return [sample_effect(preset, EffectContext(frame, 40, led, 129, 0, 9)) for led in range(129)]

        # Frame 0: the dot is at the bottom of both halves (LEDs 0 and 128), green; the top is the red base.
        start = colours(0)
        self.assertEqual((0.0, 1.0, 0.0), start[0])
        self.assertEqual((0.0, 1.0, 0.0), start[128])
        self.assertEqual((1.0, 0.0, 0.0), start[64])
        # A quarter round trip later both dots sit halfway up, mirrored; the trail is below them (red above and far below).
        quarter = colours(40)
        self.assertEqual(quarter[32], quarter[96])
        self.assertGreater(quarter[31][1], 0.99)
        self.assertGreater(quarter[26][1], quarter[22][1])
        self.assertEqual((1.0, 0.0, 0.0), quarter[40])
        self.assertEqual((1.0, 0.0, 0.0), quarter[10])
        # Half way: the dot reaches the top.
        self.assertEqual((0.0, 1.0, 0.0), colours(80)[64])

        solid = default_preset("two-tone-trail")
        solid["color"] = {"mode": "solid", "color": {"r": 0, "g": 0, "b": 1}}
        solid = validate_preset(solid)
        self.assertEqual((0.0, 0.0, 0.0), sample_effect(solid, EffectContext(0, 40, 64, 129, 0, 9)))
        self.assertEqual((0.0, 0.0, 1.0), sample_effect(solid, EffectContext(0, 40, 0, 129, 0, 9)))

    def test_weather_palette_opt_out_keeps_own_colors(self):
        preset = default_preset("color-breathing")
        preset["color"] = {"mode": "solid", "color": {"r": 1, "g": 0, "b": 0}, "weatherPalette": False}
        normalized = validate_preset(preset)
        self.assertIs(False, normalized["color"]["weatherPalette"])
        self.assertEqual(preset["color"], preset_to_json(normalized)["color"])
        weather = {"axis": "radius", "colors": [{"r": 0, "g": 1, "b": 0}, {"r": 1, "g": 1, "b": 1}]}
        unit = {"unitId": 1, "logicalPixelCount": 12, "frameOffset": 0}
        self.assertEqual({(1.0, 0.0, 0.0)}, set(render_frame(normalized, unit, 0, color_override=weather)))

        # true is the default and is not written back; anything else is rejected.
        preset["color"]["weatherPalette"] = True
        normalized = validate_preset(preset)
        self.assertNotIn("weatherPalette", preset_to_json(normalized)["color"])
        self.assertNotIn((1.0, 0.0, 0.0), set(render_frame(normalized, unit, 0, color_override=weather)))
        preset["color"]["weatherPalette"] = 0
        with self.assertRaises(ValueError):
            validate_preset(preset)

    def test_frontend_unit_variation_values_and_cycles(self):
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8-sig"))
        self.assertEqual(150, len(fixture["unitVariations"]))
        for case in fixture["unitVariations"]:
            preset = validate_preset(case["preset"])
            self.assertEqual(case["preset"], preset_to_json(preset))
            key = case["preset"]["unitVariation"]["parameter"]
            values = [preset_for_unit(preset, unit, 9)["parameters"][key] for unit in range(9)]
            self.assertEqual(case["values"], values, msg=f"{preset['effectId']} {case['preset']['unitVariation']}")
            self.assertEqual(case["completionFrames"], completion_frames(preset, 40, 9))

    def test_unit_variation_renders_each_unit_with_its_own_value(self):
        preset = default_preset("sine-swell")
        preset["unitVariation"] = {"parameter": "depth", "from": 0.1, "to": 1, "distribution": "linear"}
        normalized = validate_preset(preset)
        self.assertNotIn("unitVariation", preset_for_unit(normalized, 0, 9))

        def darkest(unit_id: int) -> float:
            unit = {"unitId": unit_id, "logicalPixelCount": 156, "frameOffset": 0}
            return min(pixel[0] for pixel in render_frame(normalized, unit, 0))

        # Trough brightness is 1 - depth: unit 1 keeps 0.9, unit 9 goes dark.
        self.assertAlmostEqual(0.9, darkest(1), places=3)
        self.assertLess(darkest(9), 0.01)

        # Count wrap follows each unit's own cycle: unit 9 (2 Hz) repeats after 20 frames, unit 1 does not.
        speed = default_preset("sine-swell")
        speed["unitVariation"] = {"parameter": "speedHz", "from": 0.2, "to": 2, "distribution": "linear"}
        speed = validate_preset(speed)
        self.assertEqual(200, completion_frames(speed, 40, 9))
        for unit_id, same in ((9, True), (1, False)):
            unit = {"unitId": unit_id, "logicalPixelCount": 156, "frameOffset": 0}
            first = render_frame(speed, unit, 0, cycle_frames=200)
            self.assertEqual(same, first == render_frame(speed, unit, 20, cycle_frames=200))

    def test_unit_variation_rejects_invalid_settings(self):
        for effect_id, variation in (
            ("sine-swell", {"parameter": "depth", "from": 0.1, "to": 1}),
            ("sine-swell", {"parameter": "depth", "from": 0.1, "to": 1, "distribution": "wave"}),
            ("sine-swell", {"parameter": "depth", "from": 0.1, "to": 2, "distribution": "linear"}),
            ("sine-swell", {"parameter": "litCount", "from": 1, "to": 2, "distribution": "linear"}),
            ("sequential-center-fill", {"parameter": "holdSeconds", "from": 0, "to": 1, "distribution": "linear"}),
            ("random-leds", {"parameter": "durationMode", "from": 0, "to": 1, "distribution": "linear"}),
        ):
            preset = default_preset(effect_id)
            preset["unitVariation"] = variation
            with self.assertRaises(ValueError, msg=f"{effect_id} {variation}"):
                validate_preset(preset)


    def test_frontend_axis_change_samples(self):
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8-sig"))
        self.assertEqual(6, len(fixture["axisChanges"]))
        for case in fixture["axisChanges"]:
            preset = validate_preset(case["preset"])
            self.assertEqual(case["preset"], preset_to_json(preset))
            for sample in case["samples"]:
                frame = sample["elapsedFrame"]
                context = EffectContext(
                    controller_frame=frame + sample["unitIndex"] * 2, controller_fps=40,
                    led_index=sample["ledIndex"], led_count=156, unit_index=sample["unitIndex"], unit_count=9,
                    global_controller_frame=frame, unit_relative_y=0.3,
                )
                actual = sample_effect(preset, context, frame)
                for channel, value in zip(("r", "g", "b"), actual):
                    self.assertAlmostEqual(sample["expected"][channel], value, places=10,
                                           msg=f"{preset['effectId']} {sample} {channel}")

    def test_axis_change_weight_once_and_repeat(self):
        once = {"to": "unit", "atSeconds": 2, "blendSeconds": 1, "repeat": False}
        self.assertEqual([0, 0, 0.5, 1, 1], [axis_change_weight(once, f, 40) for f in (0, 80, 100, 120, 10_000)])
        repeat = {**once, "repeat": True}
        self.assertEqual([0, 0, 0.5, 1, 1, 0.5, 0, 0, 0.5],
                         [axis_change_weight(repeat, f, 40) for f in (0, 79, 100, 120, 199, 220, 240, 319, 340)])

    def test_axis_change_follows_step_time_under_weather(self):
        # The weather palette keeps the effect's own axis and its axis change; render_frame times it from step start.
        preset = default_preset("full-on")
        preset["color"] = {"mode": "gradient", "axis": "strip", "colors": [{"r": 1, "g": 1, "b": 1}, {"r": 1, "g": 1, "b": 1}],
                           "axisChange": {"to": "radius", "atSeconds": 1, "blendSeconds": 0, "repeat": False}}
        normalized = validate_preset(preset)
        weather = {"axis": "unit", "colors": [{"r": 1, "g": 0, "b": 0}, {"r": 0, "g": 0, "b": 1}]}
        unit = {"unitId": 1, "logicalPixelCount": 5, "frameOffset": 7}
        strip = [(1.0, 0.0, 0.0), (0.75, 0.0, 0.25), (0.5, 0.0, 0.5), (0.25, 0.0, 0.75), (0.0, 0.0, 1.0)]
        radius = [(0.0, 0.0, 1.0), (0.5, 0.0, 0.5), (1.0, 0.0, 0.0), (0.5, 0.0, 0.5), (0.0, 0.0, 1.0)]
        self.assertEqual(strip, render_frame(normalized, unit, 39, color_override=weather))
        self.assertEqual(radius, render_frame(normalized, unit, 40, color_override=weather))
        # Solid effects take the palette's axis (here one color per unit: unit 1 is the first stop).
        solid = validate_preset(default_preset("full-on"))
        self.assertEqual({(1.0, 0.0, 0.0)}, set(render_frame(solid, unit, 0, color_override=weather)))

    def test_axis_change_rejects_invalid_settings(self):
        base = {"to": "radius", "atSeconds": 1, "blendSeconds": 0.5, "repeat": False}
        for change in ({**base, "to": "diagonal"}, {**base, "atSeconds": -1}, {**base, "blendSeconds": "1"},
                       {**base, "repeat": 1}, {**base, "extra": 1}, {"to": "radius"}, [], {**base, "atSeconds": float("nan")}):
            preset = default_preset("full-on")
            preset["color"] = {"mode": "gradient", "axis": "strip", "colors": [{"r": 1, "g": 1, "b": 1}] * 2, "axisChange": change}
            with self.assertRaises(ValueError, msg=str(change)):
                validate_preset(preset)
        preset = default_preset("full-on")
        preset["color"]["axisChange"] = base
        with self.assertRaises(ValueError):
            validate_preset(preset)


if __name__ == "__main__":
    unittest.main()


class UnitEffectTests(unittest.TestCase):
    def test_frontend_unit_effect_hashes(self):
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8-sig"))
        self.assertEqual(27, len(fixture["unitEffects"]))
        for case in fixture["unitEffects"]:
            preset = validate_preset(case["preset"])
            unit_count = case["unitCount"]
            self.assertEqual(case["totalFrames"], 2 * completion_frames(preset, 40, unit_count))
            data = bytearray()
            for frame in range(case["totalFrames"]):
                for unit_index in range(unit_count):
                    for led_index in case["leds"]:
                        data.extend(rgb_bytes([sample_effect(preset, EffectContext(
                            frame, 40, led_index, 156, unit_index, unit_count, global_controller_frame=frame,
                        ))]))
            self.assertEqual(case["sha256"], hashlib.sha256(bytes(data)).hexdigest(),
                             f"{preset['effectId']} x{unit_count}")

    def test_unit_effects_ignore_weather_timing(self):
        for effect_id in ("unit-chase", "unit-random", "roulette-ring", "unit-random-fill", "color-roam"):
            preset = validate_preset(default_preset(effect_id))
            plain = {"unitId": 6, "logicalPixelCount": 156, "frameOffset": 0}
            cloudy = {**plain, "frameOffset": 30}
            for frame in (0, 5, 37, 300):
                expected = render_frame(preset, plain, frame)
                self.assertEqual(expected, render_frame(preset, cloudy, frame), effect_id)
                self.assertEqual(expected, render_frame(preset, cloudy, frame, raining=True), effect_id)
        # 其他效果仍受影響。 / Other effects still follow the weather.
        full_on = validate_preset(default_preset("full-on"))
        unit = {"unitId": 6, "logicalPixelCount": 156, "frameOffset": 0}
        self.assertNotEqual(render_frame(full_on, unit, 0), render_frame(full_on, unit, 0, raining=True))

    def test_rain_lines_match_frontend(self):
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8-sig"))["rainLines"]
        frames = [frame for start, end in fixture["frameRanges"] for frame in range(start, end)]
        self.assertEqual(58, len(fixture["cases"]))
        for case in fixture["cases"]:
            preset = validate_preset(default_preset(case["effectId"]))
            data = bytearray()
            for frame in frames:
                for unit_index in fixture["units"]:
                    data.extend(rgb_bytes([
                        sample_effect(preset, EffectContext(
                            frame, case["fps"], led_index, 156, unit_index, 9, global_controller_frame=frame,
                        ), frame, True)
                        for led_index in range(156)
                    ]))
            self.assertEqual(case["sha256"], hashlib.sha256(bytes(data)).hexdigest(),
                             f"{case['effectId']} {case['fps']} fps")

    def test_rain_keeps_effects_without_rain_lines(self):
        for effect_id in ("random-leds", "twenty-beat", "spectrum-cycle", "moving-rings", "periodic-leds",
                          "world-upper-half", "sector-smear"):
            preset = validate_preset(default_preset(effect_id))
            unit = {"unitId": 3, "logicalPixelCount": 156, "frameOffset": 4}
            for frame in (0, 17, 333):
                self.assertEqual(render_frame(preset, unit, frame), render_frame(preset, unit, frame, raining=True), effect_id)

    def test_rain_full_on_is_streaks_of_the_sparse_density(self):
        full_on = validate_preset(default_preset("full-on"))
        unit = {"unitId": 1, "logicalPixelCount": 156, "frameOffset": 0}
        lit = [sum(1 for pixel in render_frame(full_on, unit, frame, raining=True) if pixel != (0.0, 0.0, 0.0))
               for frame in range(0, 400, 2)]
        self.assertAlmostEqual(0.18, sum(lit) / (len(lit) * 156), delta=0.02)

    def test_unit_effects_reject_unit_variation(self):
        for effect_id in ("unit-chase", "unit-random", "roulette-ring", "unit-random-fill", "color-roam"):
            preset = default_preset(effect_id)
            parameter = next(iter(preset["parameters"]))
            preset["unitVariation"] = {"parameter": parameter, "from": preset["parameters"][parameter],
                                       "to": preset["parameters"][parameter], "distribution": "linear"}
            with self.assertRaises(ValueError, msg=effect_id):
                validate_preset(preset)
