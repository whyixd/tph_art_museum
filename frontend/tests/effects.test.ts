import { describe, expect, it } from 'vitest'
import { fitParametersToLedCount } from '../src/effects'
import { centerOutSine } from '../src/effects/centerOutSine'
import { ringWeights } from '../src/effects/movingRings'
import { unitPalettePosition } from '../src/effects/randomFill'
import { rouletteRing, rouletteTiming } from '../src/effects/rouletteRing'
import { spectrumCycle } from '../src/effects/spectrumCycle'
import { unitChase } from '../src/effects/unitChase'
import { unitRandom, unitTurn } from '../src/effects/unitRandom'
import { colorRoamStrength, roamLayout } from '../src/effects/colorRoam'
import { exampleSiteLayout } from '../src/site/layout'
import {
  createDefaultEffectPreset,
  createEffectContext,
  EFFECT_MANIFEST,
  EFFECT_SCHEMA_VERSION,
  getEffectCompletion,
  getVariableParameters,
  ignoresWeatherTiming,
  axisChangeWeight,
  sampleEffect,
  withWeatherPalette,
  type EffectPreset,
} from '../src/effects'

function energy(color: { r: number; g: number; b: number }): number {
  return color.r + color.g + color.b
}

describe('effect synchronization contract', () => {
  it('exposes stable unique IDs as JSON-compatible metadata', () => {
    const encoded = JSON.stringify(EFFECT_MANIFEST)
    const decoded = JSON.parse(encoded) as typeof EFFECT_MANIFEST
    const ids = decoded.map((effect) => effect.id)

    expect(new Set(ids).size).toBe(ids.length)
    expect(decoded.find((effect) => effect.id === 'sequential-center-fill')?.label).toBe('逐月')
    expect(decoded.find((effect) => effect.id === 'periodic-leds')?.label).toBe('落雨')
    expect(decoded.find((effect) => effect.id === 'random-leds')?.label).toBe('隨機亮點')
    expect(decoded.find((effect) => effect.id === 'world-upper-half')?.label).toBe('空間上方 1/3 圓')
    expect(ids).toEqual([
      'spectrum-cycle',
      'center-out-sine',
      'moving-rings',
      'sequential-center-fill',
      'periodic-leds',
      'random-leds',
      'world-upper-half',
      'reverse-tide',
      'wide-rings',
      'comet-tail',
      'stardust-cloud',
      'color-breathing',
      'sector-smear',
      'twenty-beat',
      'sine-swell',
      'random-fill',
      'full-on',
      'unit-chase',
      'unit-random',
      'roulette-ring',
      'two-tone-trail',
      'firework-rise',
      'pillar-fill',
      'unit-random-fill',
      'color-alternate',
      'wave-split',
      'color-roam',
      'flash-fade',
      'falling-rings',
      'wind-flow',
    ])
    expect(decoded.every(
      (effect) => effect.schemaVersion === EFFECT_SCHEMA_VERSION,
    )).toBe(true)
  })

  it('derives symmetric radius coordinates across a diameter strip', () => {
    const left = createEffectContext(0, 40, 18, 101)
    const right = createEffectContext(0, 40, 82, 101)

    expect(left.normalizedRadius).toBeCloseTo(0.64)
    expect(right.normalizedRadius).toBeCloseTo(0.64)
  })
})

describe('空間上方 1/3 圓 effect', () => {
  it('lights a complete half-strip only during its upper 120-degree window', () => {
    const preset = createDefaultEffectPreset('world-upper-half')
    const litIndices = (projection: number) => Array.from({ length: 156 }, (_, index) => index)
      .filter((index) => energy(sampleEffect(
        preset,
        createEffectContext(5, 40, index, 156, 4, 9, 5, 0, projection),
      )) > 0)

    expect(litIndices(0.49)).toEqual([])
    expect(litIndices(0.5)).toEqual([])
    expect(litIndices(0.51)).toEqual(Array.from({ length: 78 }, (_, index) => index))
    expect(litIndices(1)).toEqual(litIndices(0.51))
    expect(litIndices(-0.51)).toEqual(Array.from({ length: 78 }, (_, index) => index + 78))
    expect(litIndices(0)).toEqual([])
  })

  it('smoothly fades the inner edge while keeping the outer LEDs fully bright', () => {
    const preset = createDefaultEffectPreset('world-upper-half')
    const brightness = (index: number) => sampleEffect(
      preset,
      createEffectContext(5, 40, index, 156, 0, 1, 5, 0, 1),
    ).r

    expect(brightness(0)).toBe(1)
    expect(brightness(50)).toBe(1)
    expect(brightness(65)).toBeGreaterThan(brightness(72))
    expect(brightness(72)).toBeGreaterThan(brightness(77))
    expect(brightness(77)).toBeGreaterThan(0)
    expect(brightness(78)).toBe(0)
  })
})

describe('隨機亮點 effect', () => {
  const litIndices = (frame: number, litCount: number, unitIndex = 0, holdFrames = 4) => {
    const preset = createDefaultEffectPreset('random-leds')
    preset.parameters.litCount = litCount
    preset.parameters.holdFrames = holdFrames
    return Array.from({ length: 156 }, (_, ledIndex) => ledIndex)
      .filter((ledIndex) => energy(sampleEffect(
        preset,
        createEffectContext(frame, 40, ledIndex, 156, unitIndex, 9),
      )) > 0)
  }

  it('lights exactly the configured number of distinct LEDs per semicircle', () => {
    for (const count of [1, 12, 156]) {
      expect(litIndices(0, count)).toHaveLength(count)
      expect(litIndices(1, count)).toHaveLength(count)
    }
  })

  it('is reproducible within a frame and changes across frames and units', () => {
    const initial = litIndices(0, 12)
    expect(litIndices(0, 12)).toEqual(initial)
    expect(litIndices(3, 12)).toEqual(initial)
    expect(litIndices(4, 12)).not.toEqual(initial)
    expect(litIndices(0, 12, 1)).not.toEqual(initial)
  })

  it('respects the configured change interval', () => {
    expect(litIndices(0, 12, 0, 1)).not.toEqual(litIndices(1, 12, 0, 1))
    expect(litIndices(0, 12, 0, 8)).toEqual(litIndices(7, 12, 0, 8))
    expect(litIndices(0, 12, 0, 8)).not.toEqual(litIndices(8, 12, 0, 8))
  })

  it('shortens outer exposure by radius while retaining the equal-duration mode', () => {
    const preset = createDefaultEffectPreset('random-leds')
    preset.parameters.litCount = 156
    preset.parameters.holdFrames = 8
    preset.parameters.minHoldFrames = 1
    const lit = (frame: number, index: number) => energy(sampleEffect(
      preset, createEffectContext(frame, 40, index, 156),
    )) > 0

    preset.parameters.durationMode = 1
    expect(lit(0, 0)).toBe(true)
    expect(lit(1, 0)).toBe(false)
    expect(lit(1, 77)).toBe(true)
    expect(lit(7, 77)).toBe(true)
    expect(lit(8, 0)).toBe(true)

    preset.parameters.durationMode = 0
    expect(lit(7, 0)).toBe(true)
  })
})

describe('落雨 effect', () => {
  it('lights exactly twelve single LEDs with twelve dark LEDs between them', () => {
    const preset = createDefaultEffectPreset('periodic-leds')
    const litIndices = Array.from({ length: 156 }, (_, ledIndex) => ledIndex)
      .filter((ledIndex) => energy(sampleEffect(
        preset,
        createEffectContext(0, 40, ledIndex, 156),
      )) > 0)

    expect(litIndices).toEqual(
      Array.from({ length: 12 }, (_, index) => index * 13),
    )
  })

  it('moves the configured lights around the semicircle and returns after one period', () => {
    const preset = createDefaultEffectPreset('periodic-leds')
    preset.parameters.litCount = 3
    preset.parameters.darkGap = 2
    preset.parameters.periodSeconds = 4

    const litIndices = (frame: number) => Array.from({ length: 156 }, (_, ledIndex) => ledIndex)
      .filter((ledIndex) => energy(sampleEffect(
        preset,
        createEffectContext(frame, 40, ledIndex, 156),
      )) > 0)

    expect(litIndices(0)).toEqual([0, 3, 6])
    expect(litIndices(40)).toEqual([39, 42, 45])
    expect(litIndices(158)).toEqual([1, 4, 154])
    expect(litIndices(160)).toEqual([0, 3, 6])
  })

  it('changes motion speed with the configured period', () => {
    const preset = createDefaultEffectPreset('periodic-leds')
    preset.parameters.litCount = 1
    preset.parameters.periodSeconds = 2

    const litIndices = (frame: number) => Array.from({ length: 156 }, (_, ledIndex) => ledIndex)
      .filter((ledIndex) => energy(sampleEffect(
        preset,
        createEffectContext(frame, 40, ledIndex, 156),
      )) > 0)

    expect(litIndices(40)).toEqual([78])
    expect(litIndices(80)).toEqual([0])
  })

  it('supports a 0.01-second movement period', () => {
    const period = EFFECT_MANIFEST.find((effect) => effect.id === 'periodic-leds')
      ?.parameters.find((parameter) => parameter.key === 'periodSeconds')
    expect(period).toMatchObject({ min: 0.01, step: 0.01 })

    const preset = createDefaultEffectPreset('periodic-leds')
    preset.parameters.litCount = 1
    preset.parameters.periodSeconds = 0.01

    expect(sampleEffect(preset, createEffectContext(1, 40, 78, 156)))
      .toEqual({ r: 1, g: 1, b: 1 })
    expect(sampleEffect(preset, createEffectContext(1, 40, 0, 156)))
      .toEqual({ r: 0, g: 0, b: 0 })
  })

  it('can light every LED when the gap is zero', () => {
    const preset = createDefaultEffectPreset('periodic-leds')
    preset.parameters.litCount = 156
    preset.parameters.darkGap = 0

    for (let ledIndex = 0; ledIndex < 156; ledIndex += 1) {
      expect(sampleEffect(
        preset,
        createEffectContext(0, 40, ledIndex, 156),
      )).toEqual({ r: 1, g: 1, b: 1 })
    }
  })
})

describe('逐月 effect', () => {
  const sampleUnit = (
    frame: number,
    unitIndex: number,
    ledIndex: number,
  ) => sampleEffect(
    createDefaultEffectPreset('sequential-center-fill'),
    createEffectContext(frame, 40, ledIndex, 101, unitIndex, 9, frame),
  )

  it('fills Unit 1 from the center while all other units stay dark', () => {
    const centerAfterOneSecond = sampleUnit(40, 0, 50)
    const edgeAfterOneSecond = sampleUnit(40, 0, 100)
    const unitTwoCenter = sampleUnit(40, 1, 50)

    expect(centerAfterOneSecond).toEqual({ r: 1, g: 1, b: 1 })
    expect(edgeAfterOneSecond).toEqual({ r: 0, g: 0, b: 0 })
    expect(unitTwoCenter).toEqual({ r: 0, g: 0, b: 0 })
  })

  it('keeps Unit 1 lit while Unit 2 starts filling', () => {
    const unitOneEdgeAtFullFill = sampleUnit(100, 0, 100)
    const unitOneDuringHold = sampleUnit(110, 0, 100)
    const unitOneAfterHandoff = sampleUnit(116, 0, 100)
    const unitTwoAfterHandoff = sampleUnit(117, 1, 50)

    expect(unitOneEdgeAtFullFill).toEqual({ r: 1, g: 1, b: 1 })
    expect(unitOneDuringHold).toEqual({ r: 1, g: 1, b: 1 })
    expect(unitOneAfterHandoff).toEqual({ r: 1, g: 1, b: 1 })
    expect(energy(unitTwoAfterHandoff)).toBeGreaterThan(0)
  })

  it('keeps all nine units lit after the final expansion', () => {
    const cycleFrames = 9 * (100 + 16)

    for (const frame of [cycleFrames, cycleFrames + 400]) {
      for (let unitIndex = 0; unitIndex < 9; unitIndex += 1) {
        expect(sampleUnit(frame, unitIndex, 100)).toEqual({ r: 1, g: 1, b: 1 })
      }
    }
  })
})

describe('center-out sine effect', () => {
  it('never goes dark: the trough stays at the minimum level', () => {
    const preset = createDefaultEffectPreset('center-out-sine')
    const level = (frame: number, led: number, minLevel = 0.3) => {
      const color = sampleEffect({ ...preset, parameters: { ...preset.parameters, minLevel } }, createEffectContext(frame, 40, led, 129))
      return Math.max(color.r, color.g, color.b)
    }
    const all = Array.from({ length: 115 }, (_, frame) => Array.from({ length: 129 }, (_, led) => level(frame, led))).flat()
    expect(Math.min(...all)).toBeGreaterThanOrEqual(0.3 - 1e-9)
    expect(Math.max(...all)).toBeCloseTo(1, 2)
    // 0.04 is the previous look.
    const old = Array.from({ length: 115 }, (_, frame) => level(frame, 30, 0.04))
    expect(Math.min(...old)).toBeLessThan(0.05)
  })

  it('starts bright at the center and propagates its peak outward', () => {
    const preset = createDefaultEffectPreset('center-out-sine')
    preset.parameters.speedHz = 0.3

    const centerAtStart = sampleEffect(
      preset,
      createEffectContext(0, 40, 50, 101),
    )
    const centerAtOneSecond = sampleEffect(
      preset,
      createEffectContext(40, 40, 50, 101),
    )
    const outwardPeakAtOneSecond = sampleEffect(
      preset,
      createEffectContext(40, 40, 60, 101),
    )

    expect(energy(centerAtStart)).toBeGreaterThan(energy(centerAtOneSecond))
    expect(energy(outwardPeakAtOneSecond)).toBeGreaterThan(
      energy(centerAtOneSecond),
    )
  })
})

describe('spectrum compatibility effect', () => {
  it('preserves the original first-frame edge color and brightness', () => {
    const color = sampleEffect(
      createDefaultEffectPreset('spectrum-cycle'),
      createEffectContext(0, 40, 0, 48),
    )

    expect(color.r).toBeCloseTo((0x47 / 255) * 0.42, 10)
    expect(color.g).toBeCloseTo((0xd7 / 255) * 0.42, 10)
    expect(color.b).toBeCloseTo(0.42, 10)
  })
})

describe('moving rings effect', () => {
  const RED = { r: 1, g: 0, b: 0 }
  const BLUE = { r: 0, g: 0, b: 1 }
  const rings = (ringCount: number, colors = [RED, BLUE]) => ({
    ...createDefaultEffectPreset('moving-rings'),
    parameters: { speedHz: 0.25, ringCount },
    color: { mode: 'gradient' as const, axis: 'radius' as const, colors },
  })
  const strip = (preset: EffectPreset, frame: number) =>
    Array.from({ length: 101 }, (_, led) => sampleEffect(preset, createEffectContext(frame, 40, led, 101)))
  // Weighted radius of one ring on the left half: where its centre is.
  const centreOf = (ring: number, ringCount: number, frame: number) => {
    let sum = 0
    let weighted = 0
    for (let led = 0; led <= 50; led += 1) {
      const context = createEffectContext(frame, 40, led, 101)
      const weight = ringWeights(context, { speedHz: 0.25, ringCount })[ring]
      sum += weight
      weighted += weight * context.normalizedRadius
    }
    return weighted / sum
  }

  it('gives each default ring its own colour, one LED of energy on each side', () => {
    const preset = createDefaultEffectPreset('moving-rings')
    expect(preset.color.mode).toBe('gradient')
    const pixels = Array.from({ length: 129 }, (_, led) => sampleEffect(preset, createEffectContext(0, 40, led, 129)))
    const lit = pixels.filter((color) => energy(color) > 0)
    expect(new Set(lit.map((color) => JSON.stringify(color))).size).toBeGreaterThan(2)
    const weights = Array.from({ length: 129 }, (_, led) =>
      ringWeights(createEffectContext(0, 40, led, 129), preset.parameters).reduce((sum, weight) => sum + weight, 0))
    expect(weights.reduce((sum, weight) => sum + weight, 0)).toBeCloseTo(6, 10)
  })

  it('moves every ring across the whole half, top to bottom', () => {
    // One ring: centre 0.5 + 0.5 sin(2π · 0.25 t): the bottom ends at 1 s, the top at 3 s.
    expect(centreOf(0, 1, 40)).toBeCloseTo(1, 6)
    expect(centreOf(0, 1, 120)).toBeCloseTo(0, 6)
    const top = strip(rings(1), 120)
    expect(top[50]).toEqual(RED)
  })

  it('lets neighbouring rings pass through each other', () => {
    const order = Array.from({ length: 160 }, (_, frame) => Math.sign(centreOf(0, 2, frame) - centreOf(1, 2, frame)))
    expect(order).toContain(1)
    expect(order).toContain(-1)
    // At 1.5 s both centres meet at 0.854: the LEDs there show red and blue added together.
    const meeting = strip(rings(2), 60)
    const both = meeting.filter((color) => color.r > 0 && color.b > 0)
    expect(both.length).toBeGreaterThan(0)
  })

  it('cycles the colours when there are more rings than colours, and uses one colour when solid', () => {
    // Frame 0, three rings: centres 0.5, 0.067 and 0.933; ring 3 takes colour 1 again (red), ring 2 blue.
    const three = strip(rings(3), 0)
    const near = (radius: number) => three.filter((_, led) => Math.abs(Math.abs(led / 50 - 1) - radius) < 0.025 && energy(three[led]) > 0)
    expect(near(0.933).every((color) => color.b === 0 && color.r > 0)).toBe(true)
    expect(near(0.067).every((color) => color.r === 0 && color.b > 0)).toBe(true)
    const solid = { ...rings(3), color: { mode: 'solid' as const, color: { r: 0, g: 1, b: 0 } } }
    const green = strip(solid, 0).filter((color) => energy(color) > 0)
    expect(green.every((color) => color.r === 0 && color.b === 0 && color.g <= 1)).toBe(true)
  })
})

describe('effect color controls', () => {
  it('preserves the previous default colors across frames and LED positions', () => {
    for (const effect of [centerOutSine, spectrumCycle]) {
      const preset = createDefaultEffectPreset(effect.manifest.id)
      for (const frame of [0, 1, 4, 19, 20]) {
        for (const ledIndex of [0, 40, 77, 155]) {
          const context = createEffectContext(frame, 40, ledIndex, 156)
          const original = effect.sample(context, preset.parameters)
          const current = sampleEffect(preset, context)
          expect(current.r).toBeCloseTo(original.r, 10)
          expect(current.g).toBeCloseTo(original.g, 10)
          expect(current.b).toBeCloseTo(original.b, 10)
        }
      }
    }
  })
  it('accepts solid colors for every effect while keeping unlit LEDs black', () => {
    for (const effect of EFFECT_MANIFEST) {
      const preset = createDefaultEffectPreset(effect.id)
      preset.color = { mode: 'solid', color: { r: 1, g: 0, b: 0 } }
      // random-fill starts dark and lights its first LED after about 4.8 s; color-alternate is off at frame 40.
      const frame = effect.id === 'random-fill' ? 400 : effect.id === 'color-alternate' ? 0 : 40
      const colors = Array.from({ length: 156 }, (_, ledIndex) => sampleEffect(
        preset,
        createEffectContext(frame, 40, ledIndex, 156, 0, 1, frame, 1),
      ))
      expect(colors.some((color) => color.r > 0), effect.id).toBe(true)
      expect(colors.every((color) => color.g === 0 && color.b === 0), effect.id).toBe(true)
    }
  })

  it('maps gradient endpoints along the strip and mirrors a radial gradient', () => {
    const preset = createDefaultEffectPreset('periodic-leds')
    preset.parameters.litCount = 3
    preset.parameters.darkGap = 0
    preset.color = {
      mode: 'gradient',
      axis: 'strip',
      colors: [{ r: 1, g: 0, b: 0 }, { r: 0, g: 0, b: 1 }],
    }
    const at = (index: number) => sampleEffect(
      preset,
      createEffectContext(0, 40, index, 3, 0, 1, 0, 1),
    )
    expect(at(0)).toEqual({ r: 1, g: 0, b: 0 })
    expect(at(1)).toEqual({ r: 0.5, g: 0, b: 0.5 })
    expect(at(2)).toEqual({ r: 0, g: 0, b: 1 })

    preset.color = { ...preset.color, axis: 'radius' }
    expect(at(0)).toEqual(at(2))
    expect(at(1)).toEqual({ r: 1, g: 0, b: 0 })
    expect(at(0)).toEqual({ r: 0, g: 0, b: 1 })
  })

  it('keeps the spectrum gradient cycling and allows a solid override', () => {
    const preset = createDefaultEffectPreset('spectrum-cycle')
    const at = (frame: number) => sampleEffect(
      preset,
      createEffectContext(frame, 40, 0, 48),
    )
    expect(at(0)).not.toEqual(at(4))
    preset.color = { mode: 'solid', color: { r: 1, g: 0, b: 0 } }
    expect(at(0)).toEqual({ r: 0.42, g: 0, b: 0 })
    expect(at(4).r).toBeLessThan(at(0).r)
  })

  it('gives each unit one solid color sampled across the units', () => {
    const preset = createDefaultEffectPreset('color-breathing')
    preset.color = {
      mode: 'gradient', axis: 'unit', colors: [{ r: 1, g: 0, b: 0 }, { r: 0, g: 0, b: 1 }],
    }
    // Frame 0 of color-breathing is full brightness on every LED.
    const unitColors = (unitIndex: number, unitCount = 9) => new Set([0, 40, 77].map((led) => JSON.stringify(
      sampleEffect(preset, createEffectContext(0, 40, led, 156, unitIndex, unitCount)),
    )))

    expect(unitColors(0)).toEqual(new Set([JSON.stringify({ r: 1, g: 0, b: 0 })]))
    expect(unitColors(4)).toEqual(new Set([JSON.stringify({ r: 0.5, g: 0, b: 0.5 })]))
    expect(unitColors(8)).toEqual(new Set([JSON.stringify({ r: 0, g: 0, b: 1 })]))
    expect(unitColors(0, 1)).toEqual(new Set([JSON.stringify({ r: 1, g: 0, b: 0 })]))
  })
})

describe('random-fill', () => {
  const fps = 40
  const preset = createDefaultEffectPreset('random-fill')
  const brightness = (frame: number, led: number, unit = 0) => {
    const color = sampleEffect(preset, createEffectContext(frame, fps, led, 156, unit, 9))
    return Math.max(color.r, color.g, color.b)
  }
  const litCount = (frame: number, unit = 0) =>
    Array.from({ length: 156 }, (_, led) => brightness(frame, led, unit)).filter((value) => value > 0).length

  it('lights LEDs one by one in random order until the strip is full, then fades out', () => {
    expect(litCount(0)).toBe(0)
    // Lit count follows 156 * (t / 60 s)^2: the first LED at 60 * sqrt(1/156) ≈ 4.8 s, then faster and faster.
    const perFrame = Array.from({ length: 60 * fps + 1 }, (_, frame) => litCount(frame))
    perFrame.slice(1).forEach((count, frame) => expect(count - perFrame[frame]).toBeLessThanOrEqual(1))
    expect(perFrame[192 - 1]).toBe(0)
    expect(perFrame[192]).toBe(1)
    expect(perFrame[30 * fps]).toBe(39)
    expect(perFrame[60 * fps]).toBe(156)
    const firstHalf = perFrame[30 * fps] - perFrame[0]
    const secondHalf = perFrame[60 * fps] - perFrame[30 * fps]
    expect(secondHalf).toBeGreaterThan(2 * firstHalf)
    const counts = [10, 20, 30, 40, 50].map((seconds) => litCount(seconds * fps))
    counts.reduce((previous, count) => { expect(count).toBeGreaterThan(previous); return count }, 0)
    // Fill 60 s, then hold 5 s at full brightness and fade out over 3 s.
    expect(Array.from({ length: 156 }, (_, led) => brightness(65 * fps - 1, led)).every((value) => value === 1)).toBe(true)
    expect(litCount(68 * fps - 1)).toBe(0)
    expect(litCount(68 * fps)).toBe(0)
    expect(createEffectCompletionFrames()).toBe(68 * fps)
  })

  it('uses a different random order per unit and per round', () => {
    const order = (frame: number, unit: number) =>
      Array.from({ length: 156 }, (_, led) => brightness(frame, led, unit) > 0)
    expect(order(400, 0)).not.toEqual(order(400, 1))
    expect(order(400, 0)).not.toEqual(order(68 * fps + 400, 0))
  })

  it('gives each unit one solid palette color, skipping so neighbours are not adjacent', () => {
    const positions = Array.from({ length: 9 }, (_, unit) => unitPalettePosition(unit, 9) * 8)
    expect(positions.map(Math.round)).toEqual([0, 4, 8, 3, 7, 2, 6, 1, 5])
    positions.slice(1).forEach((position, index) =>
      expect(Math.abs(position - positions[index])).toBeGreaterThanOrEqual(4))
    expect(unitPalettePosition(0, 1)).toBe(0)

    for (const axis of ['unit', 'strip', 'radius'] as const) {
      const solid = { ...preset, color: { mode: 'gradient' as const, axis, colors: [{ r: 1, g: 0, b: 0 }, { r: 0, g: 0, b: 1 }] } }
      const colors = new Set([0, 77, 155].map((led) =>
        JSON.stringify(sampleEffect(solid, createEffectContext(61 * fps, fps, led, 156, 1, 9)))))
      expect(colors).toEqual(new Set([JSON.stringify({ r: 0.5, g: 0, b: 0.5 })]))
    }
  })

  it('staggers the units\' starts in a fresh random order each round', () => {
    const staggered = { ...preset, parameters: { ...preset.parameters, fillSeconds: 5, acceleration: 1, holdSeconds: 1, fadeOutSeconds: 0, staggerSeconds: 2 } }
    const unitLit = (frame: number, unit: number) => Array.from({ length: 156 }, (_, led) => {
      const color = sampleEffect(staggered, createEffectContext(frame, fps, led, 156, unit, 9))
      return Math.max(color.r, color.g, color.b)
    }).filter((value) => value > 0).length
    // One unit runs 6 s; the whole round adds the 2 s stagger.
    expect(getEffectCompletion(staggered, fps, 9)?.frames).toBe(8 * fps)
    const startOf = (round: number, unit: number) => {
      const base = round * 8 * fps
      let frame = base
      while (unitLit(frame, unit) === 0) frame += 1
      return frame - base
    }
    const firstLit = Math.floor(5 * fps / 156) // the first LED lights this many frames after a unit's start
    const delays = (round: number) => Array.from({ length: 9 }, (_, unit) => startOf(round, unit) - firstLit)
    const first = delays(0)
    // Evenly spread over the 2 s (every 10 frames), one unit per slot.
    expect([...first].sort((a, b) => a - b)).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80])
    expect(delays(1)).not.toEqual(first)
    // Each unit goes dark after its own round (fade out 0 would otherwise stay lit) and waits for the round to end.
    const last = first.indexOf(0)
    expect(unitLit(6 * fps - 1, last)).toBe(156)
    expect(unitLit(6 * fps, last)).toBe(0)
    expect(unitLit(8 * fps - 1, last)).toBe(0)
    // The stagger is the same for every unit.
    expect(getVariableParameters('random-fill').map((parameter) => parameter.key)).not.toContain('staggerSeconds')
  })

  function createEffectCompletionFrames() {
    return getEffectCompletion(preset, fps, 9)?.frames
  }
})

describe('full-on fade out', () => {
  const at = (parameters: Record<string, number>, frame: number) => sampleEffect(
    { ...createDefaultEffectPreset('full-on'), parameters: { ...createDefaultEffectPreset('full-on').parameters, ...parameters } },
    createEffectContext(frame, 40, 10, 129),
  ).r

  it('stays fully lit by default', () => {
    expect([0, 400, 40000].map((frame) => at({}, frame))).toEqual([1, 1, 1])
    expect(getEffectCompletion(createDefaultEffectPreset('full-on'), 40, 9)).toBeNull()
  })

  it('holds, fades out linearly and then stays dark', () => {
    // Hold 1 s (40 frames), fade 2 s (80 frames).
    const fade = { holdSeconds: 1, fadeOutSeconds: 2 }
    expect(at(fade, 39)).toBe(1)
    expect(at(fade, 40)).toBeCloseTo(1 - 1 / 80, 12)
    expect(at(fade, 79)).toBeCloseTo(0.5, 12)
    expect(at(fade, 119)).toBe(0)
    expect(at(fade, 4000)).toBe(0)
    expect(at({ holdSeconds: 0, fadeOutSeconds: 1 }, 0)).toBeCloseTo(1 - 1 / 40, 12)
  })
})

describe('wave-split', () => {
  const preset = createDefaultEffectPreset('wave-split')
  const flat = { ...preset, parameters: { ...preset.parameters, amplitudeMeters: 0, foamCm: 0, softnessCm: 0, levelMeters: 5 } }
  const at = (target: EffectPreset, z: number, led: number, frame = 0, x = 1000) => {
    const context = createEffectContext(frame, 40, led, 129, 0, 24)
    context.unitPosition = { x, y: 0, z }
    const color = sampleEffect(target, context)
    return { r: +color.r.toFixed(9), g: +color.g.toFixed(9), b: +color.b.toFixed(9) }
  }
  const AMBER = { r: 1, g: 0.55, b: 0.15 }
  const BLUE = { r: 0, g: 0.3, b: 1 }

  it('splits each sphere at the water height: first colour above, last below', () => {
    expect(at(flat, 500, 64)).toEqual(AMBER) // top LED above a 5 m surface
    expect(at(flat, 500, 0)).toEqual(BLUE) // bottom LED below it
    expect(at(flat, 600, 0)).toEqual(AMBER)
    expect(at(flat, 400, 64)).toEqual(BLUE)
  })

  it('draws a foam line at the waterline and moves the surface along x', () => {
    const foamy = { ...flat, parameters: { ...flat.parameters, foamCm: 10 } }
    expect(at(foamy, 500, 32)).toEqual({ r: 1, g: 1, b: 1 }) // LED 32 is level with the centre
    // A moving wave: the same sphere changes over time and differs between positions along the wave.
    const centreColour = (frame: number, x: number) => at(preset, 620, 64, frame, x)
    expect(new Set([0, 40, 80, 120, 160].map((frame) => JSON.stringify(centreColour(frame, 1000)))).size).toBeGreaterThan(1)
    expect(new Set([0, 250, 500, 750].map((x) => JSON.stringify(centreColour(0, 1000 + x)))).size).toBeGreaterThan(1)
  })

  it('lights only the water and foam with a solid colour', () => {
    const solid = { ...flat, color: { mode: 'solid' as const, color: { r: 0, g: 1, b: 0 } } }
    expect(at(solid, 500, 0)).toEqual({ r: 0, g: 1, b: 0 })
    expect(at(solid, 500, 64)).toEqual({ r: 0, g: 0, b: 0 })
  })
})

describe('color-alternate', () => {
  const at = (preset: EffectPreset, frame: number) => sampleEffect(preset, createEffectContext(frame, 40, 30, 129, 2, 9))

  it('switches between the first and last colour every interval, down to one frame', () => {
    const preset = createDefaultEffectPreset('color-alternate')
    expect(getEffectCompletion(preset, 40, 9)?.frames).toBe(16)
    expect(at(preset, 0)).toEqual({ r: 1, g: 0, b: 0 })
    expect(at(preset, 7)).toEqual({ r: 1, g: 0, b: 0 })
    expect(at(preset, 8)).toEqual({ r: 0, g: 0.35, b: 1 })
    expect(at(preset, 16)).toEqual({ r: 1, g: 0, b: 0 })
    const fastest = { ...preset, parameters: { intervalFrames: 1 } }
    expect([0, 1, 2, 3].map((frame) => at(fastest, frame).r)).toEqual([1, 0, 1, 0])
    const three = { ...preset, color: { mode: 'gradient' as const, axis: 'radius' as const, colors: [{ r: 1, g: 0, b: 0 }, { r: 0, g: 1, b: 0 }, { r: 0, g: 0, b: 1 }] } }
    expect(at(three, 8)).toEqual({ r: 0, g: 0, b: 1 })
  })

  it('strobes a solid colour on and off', () => {
    const solid = { ...createDefaultEffectPreset('color-alternate'), color: { mode: 'solid' as const, color: { r: 0, g: 1, b: 0 } } }
    expect(at(solid, 0)).toEqual({ r: 0, g: 1, b: 0 })
    expect(at(solid, 8)).toEqual({ r: 0, g: 0, b: 0 })
  })
})

describe('pillar-fill', () => {
  const fps = 40
  const preset = createDefaultEffectPreset('pillar-fill')
  const level = (frame: number, unit: number, rank?: number) => {
    const context = createEffectContext(frame, fps, 10, 129, unit, 9)
    if (rank !== undefined) context.unitRank = rank
    return sampleEffect(preset, context).r
  }

  it('lights whole units one by one in pillar order, holds, then fades out together', () => {
    // Step 0.5 s, fade in 0.3 s, hold 2 s, fade out 1 s, dark 0.5 s: 8 × 20 + 12 + 80 + 40 + 20 frames.
    expect(getEffectCompletion(preset, fps, 9)?.frames).toBe(312)
    expect(level(0, 0)).toBeCloseTo(1 / 12, 12)
    expect(level(11, 0)).toBe(1)
    expect(level(19, 1)).toBe(0)
    expect(level(20, 1)).toBeCloseTo(1 / 12, 12)
    // The rank, not the unit number, sets the order.
    expect(level(20, 1, 5)).toBe(0)
    expect(level(111, 1, 5)).toBe(1)
    expect(level(250, 4)).toBe(1)
    expect(level(260, 4)).toBeGreaterThan(0)
    expect(level(260, 4)).toBeLessThan(1)
    expect(level(300, 4)).toBe(0)
    expect(level(312, 0)).toBeCloseTo(1 / 12, 12)
  })

  it('starts slow and speeds up with acceleration, over the same total time', () => {
    const fast = { ...preset, parameters: { ...preset.parameters, acceleration: 2 } }
    const starts = Array.from({ length: 9 }, (_, rank) => {
      let frame = 0
      while (sampleEffect(fast, Object.assign(createEffectContext(frame, fps, 10, 129, 0, 9), { unitRank: rank })).r === 0) frame += 1
      return frame
    })
    // 160 frames from the first start to the last: round(160 · sqrt(r / 8)).
    expect(starts).toEqual([0, 57, 80, 98, 113, 126, 139, 150, 160])
    const gaps = starts.slice(1).map((start, index) => start - starts[index])
    gaps.slice(1).forEach((gap, index) => expect(gap).toBeLessThanOrEqual(gaps[index]))
    expect(getEffectCompletion(fast, fps, 9)?.frames).toBe(312)
  })
})

describe('sequential-center-fill from both ends', () => {
  const preset = { ...createDefaultEffectPreset('sequential-center-fill'), parameters: { expansionSeconds: 1, holdSeconds: 0, fromBothEnds: 1 } }
  const outer = (frame: number, unit: number, units = 24) =>
    sampleEffect(preset, createEffectContext(frame, 40, 0, 129, unit, units, frame)).r

  it('lights units 1 and N together, then 2 and N-1, towards the middle', () => {
    expect(getEffectCompletion(preset, 40, 24)?.frames).toBe(481)
    expect(getEffectCompletion(preset, 40, 9)?.frames).toBe(201)
    expect([outer(41, 0), outer(41, 23)]).toEqual([1, 1])
    expect([outer(41, 1), outer(41, 22), outer(41, 2)]).toEqual([0, 0, 0])
    expect([outer(81, 1), outer(81, 22)]).toEqual([1, 1])
    expect([outer(441, 10), outer(441, 13), outer(441, 11)]).toEqual([1, 1, 0])
    expect(outer(481, 11)).toBe(1)
    expect(outer(161, 4, 9)).toBe(0)
    expect(outer(201, 4, 9)).toBe(1)
    expect(createDefaultEffectPreset('sequential-center-fill').parameters.fromBothEnds).toBe(0)
  })
})

describe('unit-random-fill', () => {
  const fps = 40
  const preset = createDefaultEffectPreset('unit-random-fill')
  const level = (frame: number, unit: number, rank?: number) => {
    const context = createEffectContext(frame, fps, 10, 129, unit, 24)
    if (rank !== undefined) context.unitRank = rank
    return sampleEffect(preset, context).r
  }

  it('fades whole units in one by one in a fresh random order each round, then fades out together', () => {
    // Step 1.5 s, fade in 4 s, hold 5 s, fade out 3 s, dark 1 s, 24 units: 23 × 60 + 160 + 200 + 120 + 40 frames.
    const cycle = getEffectCompletion(preset, fps, 24)!.frames
    expect(cycle).toBe(1900)
    expect(getVariableParameters('unit-random-fill')).toEqual([])
    expect(ignoresWeatherTiming('unit-random-fill')).toBe(true)
    const orders = [0, 1, 2].map((round) => {
      const base = round * cycle
      const starts = Array.from({ length: 24 }, (_, unit) => {
        let frame = base
        while (level(frame, unit) === 0) frame += 1
        expect(level(frame, unit)).toBeCloseTo(1 / 160, 12)
        expect(level(frame + 159, unit)).toBe(1)
        expect(level(base + 1739, unit)).toBe(1)
        expect(level(base + cycle - 1, unit)).toBe(0)
        return frame - base
      })
      expect([...starts].sort((a, b) => a - b)).toEqual(Array.from({ length: 24 }, (_, index) => index * 60))
      const order = starts.map((start, unit) => [start, unit]).sort((a, b) => a[0] - b[0]).map(([, unit]) => unit)
      // Overlap: when the third unit starts, the first two are still brightening.
      const third = base + starts[order[2]]
      order.slice(0, 3).forEach((unit) => {
        expect(level(third, unit)).toBeGreaterThan(0)
        expect(level(third, unit)).toBeLessThan(1)
      })
      return order
    })
    expect(orders[1]).not.toEqual(orders[0])
    expect(orders[2]).not.toEqual(orders[1])
    // The pillar rank does not change the order.
    expect(level(500, 3, 20)).toBe(level(500, 3))
  })
})

describe('flash-fade', () => {
  const preset = createDefaultEffectPreset('flash-fade')
  const level = (frame: number, unit = 3) => sampleEffect(preset, createEffectContext(frame, 40, 20, 129, unit, 24)).r

  it('attacks quickly, fades slowly (squared), stays dark, then repeats on every unit together', () => {
    // 0.15 s attack, 3 s fade, 1 s dark at 40 FPS: 6 + 120 + 40 frames.
    expect(getEffectCompletion(preset, 40, 24)!.frames).toBe(166)
    expect(level(0)).toBeCloseTo(1 / 6, 12)
    expect(level(6)).toBe(1)
    expect(level(66)).toBeCloseTo(0.25, 12)
    expect(level(126)).toBe(0)
    expect(level(166)).toBeCloseTo(1 / 6, 12)
    expect(Array.from({ length: 24 }, (_, unit) => level(30, unit))).toEqual(Array(24).fill(level(30)))
  })
})

describe('falling-rings', () => {
  // 129 顆：第 64 顆在頂部（半徑 0），第 0、128 顆在底部；相鄰兩顆差 1/64。
  // 129 LEDs: LED 64 is the top (radius 0), LEDs 0 and 128 the bottom; neighbours are 1/64 apart.
  const base = createDefaultEffectPreset('falling-rings')
  const solid: EffectPreset = {
    ...base, parameters: { ...base.parameters, acceleration: 2 }, color: { mode: 'solid', color: { r: 1, g: 1, b: 1 } },
  }
  const level = (preset: EffectPreset, frame: number, led: number, unit = 0) =>
    sampleEffect(preset, createEffectContext(frame, 40, led, 129, unit, 24)).r

  it('is born as a point at the top and falls faster and faster to the bottom', () => {
    // 預設值但加速程度 2：落下 2.5 s = 100 影格、每 0.8 s = 32 影格生成一個、環寬 3、拖尾 12。
    // Defaults (with acceleration 2): a 100-frame fall, a ring every 32 frames, 3 wide, a 12-LED trail.
    expect(getEffectCompletion(solid, 40, 24)!.frames).toBe(32)
    expect([63, 64, 65].map((led) => level(solid, 0, led))).toEqual([1, 1, 1])
    // 第 0 格之前生成的環也在落（連續不斷）：上一個環在 (32 / 100)^2。 / Earlier rings are falling too: the last at (0.32)^2.
    expect(level(solid, 0, Math.round(64 - 0.32 ** 2 * 64))).toBe(1)
    expect(level(solid, 0, 30)).toBe(0)
    // 一半時間只落下 1/4（(0.5)^2），兩邊半圓對稱；前方暗、上方拖尾漸暗。
    // Half the time covers a quarter ((0.5)^2) on both halves; dark ahead, a fading trail above.
    expect(level(solid, 50, 48)).toBe(1)
    expect(level(solid, 50, 80)).toBe(1)
    expect(level(solid, 50, 46)).toBe(0)
    expect(level(solid, 50, 53)).toBeCloseTo((1 - 3.5 / 12) ** 2, 12)
    // 第 100 格落到底，之後拖尾跟著離開。 / At frame 100 it reaches the bottom; then the trail leaves too.
    expect(level(solid, 100, 0)).toBe(1)
    expect(level(solid, 100, 128)).toBe(1)
    const constant = { ...solid, parameters: { ...solid.parameters, acceleration: 1, intervalSeconds: 10 } }
    expect(level(constant, 50, 32)).toBe(1)          // 等速：一半時間落下一半 / constant speed: half way
    expect(level(constant, 130, 1)).toBe(0)
    expect(Array.from({ length: 24 }, (_, unit) => level(solid, 77, 40, unit))).toEqual(Array(24).fill(level(solid, 77, 40)))
  })

  it('repeats every cycle, one ring per colour when each ring takes a colour', () => {
    const preset = createDefaultEffectPreset('falling-rings')
    expect(getEffectCompletion(preset, 40, 24)!.frames).toBe(96)
    const trail = { ...preset, parameters: { ...preset.parameters, colorMode: 1 } }
    expect(getEffectCompletion(trail, 40, 24)!.frames).toBe(32)
    const strip = (p: EffectPreset, frame: number) => Array.from({ length: 129 }, (_, led) =>
      sampleEffect(p, createEffectContext(frame, 40, led, 129, 0, 24)))
    // 依次數播放時影格取餘數：一輪後畫面完全相同，所以接縫不跳。 / Count playback wraps the frame: no seam.
    for (const frame of [0, 17, 95]) expect(strip(preset, frame + 96)).toEqual(strip(preset, frame))
    expect(strip(trail, 40)).toEqual(strip(trail, 8))
  })

  it('falls at a constant speed by default', () => {
    // 預設等速：一半時間落下一半（第 50 格在半徑 0.5 = 第 32 顆）。 / Constant by default: half way at half time.
    const steady: EffectPreset = { ...base, color: solid.color }
    expect(level(steady, 50, 32)).toBe(1)
    expect(level(steady, 50, 48)).toBe(0)
  })

  it('colours each ring in turn, by its trail, or along the axis', () => {
    const colors = [{ r: 1, g: 0, b: 0 }, { r: 0, g: 1, b: 0 }, { r: 0, g: 0, b: 1 }]
    const gradient = (colorMode: number): EffectPreset => ({
      ...createDefaultEffectPreset('falling-rings'),
      parameters: { ...solid.parameters, colorMode },
      color: { mode: 'gradient', axis: 'radius', colors },
    })
    const at = (preset: EffectPreset, frame: number, led: number) =>
      sampleEffect(preset, createEffectContext(frame, 40, led, 129, 0, 24))
    // 第 50 格：第 0 個環在半徑 0.25（第 48 顆），第 1 個環剛生成 18 格、在頂部附近。
    // Frame 50: ring 0 is at radius 0.25 (LED 48), ring 1 was born 18 frames ago near the top.
    expect(at(gradient(0), 50, 48)).toEqual(colors[0])
    expect(at(gradient(0), 50, 64)).toEqual({ r: 0, g: expect.closeTo((1 - (0.18 ** 2 * 64 - 1.5) / 12) ** 2, 12), b: 0 })
    expect(at(gradient(1), 50, 48)).toEqual(colors[0])          // 環本身是第一色 / the ring is the first colour
    expect(at(gradient(1), 50, 53).b).toBe(0)
    expect(at(gradient(1), 50, 53).g).toBeGreaterThan(0)         // 拖尾往後面的顏色 / the trail moves to later colours
    expect(at(gradient(2), 50, 48)).toEqual({ r: expect.closeTo(0.5, 12), g: expect.closeTo(0.5, 12), b: 0 })
  })
})

describe('color-roam', () => {
  const fps = 40
  const preset = createDefaultEffectPreset('color-roam')
  const positions = exampleSiteLayout().spinners
  const strengths = (frame: number, parameters = preset.parameters) => Array.from({ length: 24 }, (_, unit) => {
    const context = createEffectContext(frame, fps, 5, 129, unit, 24, frame)
    context.unitPositions = positions
    return colorRoamStrength(context, parameters)
  })

  it('walks unit to unit among the nearest not just visited, sliding smoothly between them', () => {
    expect(getVariableParameters('color-roam')).toEqual([])
    expect(ignoresWeatherTiming('color-roam')).toBe(true)
    expect(getEffectCompletion(preset, fps, 24)!.frames).toBe(160 * 24)
    const { neighbors } = roamLayout(positions, 24)
    const visited: number[] = []
    for (let step = 0; step < 30; step += 1) {
      const values = strengths(step * 160)
      const current = values.indexOf(Math.max(...values))
      expect(values[current]).toBe(1)
      if (visited.length > 0) {
        const recent = visited.slice(-3, -1)
        expect(neighbors[visited.at(-1)!].filter((other) => !recent.includes(other)).slice(0, 3)).toContain(current)
        expect(visited.slice(-3)).not.toContain(current)
      }
      visited.push(current)
    }
    let last = strengths(0)
    for (let frame = 1; frame < 160 * 6; frame += 1) {
      const now = strengths(frame)
      expect(Math.max(...now.map((value, unit) => Math.abs(value - last[unit])))).toBeLessThan(0.05)
      last = now
    }
  })

  it('shows A on the roamer and B far away; solid colour is dark away from it', () => {
    const color = (unit: number, value = preset) => {
      const context = createEffectContext(0, fps, 5, 129, unit, 24, 0)
      context.unitPositions = positions
      return sampleEffect(value, context)
    }
    if (preset.color.mode !== 'gradient') throw new Error('gradient default expected')
    const colors = Array.from({ length: 24 }, (_, unit) => color(unit))
    expect(colors).toContainEqual(preset.color.colors[1])
    expect(colors).toContainEqual(preset.color.colors[0])
    const solid = { ...preset, color: { mode: 'solid' as const, color: { r: 1, g: 1, b: 1 } } }
    const levels = Array.from({ length: 24 }, (_, unit) => color(unit, solid).r)
    expect(Math.max(...levels)).toBe(1)
    expect(Math.min(...levels)).toBe(0)
  })

  it('without a layout places the units in a row and still roams', () => {
    const { points, neighbors } = roamLayout(undefined, 5)
    expect(points).toEqual([[0], [250], [500], [750], [1000]])
    expect(neighbors[2]).toEqual([1, 3, 0, 4])
  })
})

describe('firework-rise', () => {
  const fps = 40
  const preset = createDefaultEffectPreset('firework-rise')
  const levels = (frame: number, parameters: Record<string, number> = {}) =>
    Array.from({ length: 129 }, (_, led) => sampleEffect(
      { ...preset, parameters: { ...preset.parameters, ...parameters } },
      createEffectContext(frame, fps, led, 129, 0, 9),
    ).r)

  it('shoots a meteor up both halves with a tail that breaks up as it fades', () => {
    // Rise 1.5 s (60 frames) plus a 1 s gap.
    expect(getEffectCompletion(preset, fps, 9)?.frames).toBe(100)
    const start = levels(0)
    expect([start[0], start[128], start[64]]).toEqual([1, 1, 0])
    const mid = levels(30)
    expect([mid[32], mid[96]]).toEqual([1, 1]) // the head is halfway up
    expect(mid.slice(36, 93).every((value) => value === 0)).toBe(true) // nothing above it yet
    expect(mid[20]).toBeGreaterThan(0)
    expect(mid[20]).toBeLessThan(1)
    expect(mid[31]).toBeGreaterThan(mid[5])
    // After reaching the top the tail keeps fading through the gap; the next meteor starts at frame 100.
    expect(levels(70)[64]).toBeGreaterThan(0)
    expect(levels(70)[64]).toBeLessThan(1)
    expect(levels(100)[0]).toBe(1)
  })

  it('breaks the tail up with per-LED rates, or fades evenly without randomness', () => {
    const tail = (parameters: Record<string, number>) => levels(55, parameters).slice(0, 52)
    const even = tail({ randomness: 0 })
    even.slice(1).forEach((value, index) => expect(value).toBeGreaterThanOrEqual(even[index]))
    const broken = tail({ randomness: 1 })
    expect(broken.slice(1).some((value, index) => value < broken[index])).toBe(true)
  })

  it('falls from the top with direction 1 and colours by the trail when asked', () => {
    const down = levels(0, { direction: 1 })
    expect([down[64], down[0]]).toEqual([1, 0])
    const coloured = {
      ...preset,
      parameters: { ...preset.parameters, trailColor: 1, randomness: 0 },
      color: { mode: 'gradient' as const, axis: 'strip' as const, colors: [{ r: 1, g: 1, b: 1 }, { r: 1, g: 0, b: 0 }] },
    }
    const at = (led: number) => sampleEffect(coloured, createEffectContext(30, fps, led, 129, 0, 9))
    expect(at(32)).toEqual({ r: 1, g: 1, b: 1 })
    expect(at(20).g).toBeLessThan(at(20).r)
  })
})

describe('two-tone-trail', () => {
  const fps = 40
  const preset = createDefaultEffectPreset('two-tone-trail')
  const colours = (frame: number) =>
    Array.from({ length: 129 }, (_, led) => sampleEffect(preset, createEffectContext(frame, fps, led, 129, 0, 9)))

  it('keeps a red base while a green dot runs up and down both halves with a trail', () => {
    expect(getEffectCompletion(preset, fps, 9)?.frames).toBe(160)
    const start = colours(0)
    expect(start[0]).toEqual({ r: 0, g: 1, b: 0 })
    expect(start[128]).toEqual({ r: 0, g: 1, b: 0 })
    expect(start[64]).toEqual({ r: 1, g: 0, b: 0 })
    const quarter = colours(40)
    expect(quarter[32]).toEqual(quarter[96])
    expect(quarter[31].g).toBeGreaterThan(0.99)
    expect(quarter[26].g).toBeGreaterThan(quarter[22].g)
    expect(quarter[40]).toEqual({ r: 1, g: 0, b: 0 })
    expect(quarter[10]).toEqual({ r: 1, g: 0, b: 0 })
    expect(colours(80)[64]).toEqual({ r: 0, g: 1, b: 0 })
  })

  it('shows only the dot and trail with a solid colour', () => {
    const solid = { ...preset, color: { mode: 'solid' as const, color: { r: 0, g: 0, b: 1 } } }
    expect(sampleEffect(solid, createEffectContext(0, fps, 64, 129, 0, 9))).toEqual({ r: 0, g: 0, b: 0 })
    expect(sampleEffect(solid, createEffectContext(0, fps, 0, 129, 0, 9))).toEqual({ r: 0, g: 0, b: 1 })
  })
})

describe('weather palette', () => {
  const palette = { mode: 'gradient' as const, axis: 'radius' as const, colors: [{ r: 1, g: 0, b: 0 }, { r: 0, g: 0, b: 1 }] }

  it('swaps colors but keeps each gradient effect\'s own axis', () => {
    for (const axis of ['strip', 'radius', 'unit'] as const) {
      const preset = { ...createDefaultEffectPreset('sine-swell'), color: { mode: 'gradient' as const, axis, colors: [{ r: 1, g: 1, b: 1 }, { r: 0, g: 1, b: 0 }] } }
      expect(withWeatherPalette(preset, palette).color).toEqual({ ...palette, axis })
    }
  })

  it('gives solid effects the palette with its own axis', () => {
    const preset = { ...createDefaultEffectPreset('full-on'), color: { mode: 'solid' as const, color: { r: 1, g: 1, b: 1 } } }
    expect(withWeatherPalette(preset, palette).color).toEqual(palette)
  })

  it('keeps the effect\'s axis change', () => {
    const axisChange = { to: 'unit' as const, atSeconds: 2, blendSeconds: 1, repeat: false }
    const preset = { ...createDefaultEffectPreset('full-on'), color: { mode: 'gradient' as const, axis: 'strip' as const, axisChange, colors: [{ r: 1, g: 1, b: 1 }, { r: 0, g: 1, b: 0 }] } }
    expect(withWeatherPalette(preset, palette).color).toEqual({ ...palette, axis: 'strip', axisChange })
  })
})

describe('gradient axis change', () => {
  const fps = 40

  it('blends once from the effect axis to the new one', () => {
    const change = { to: 'unit' as const, atSeconds: 2, blendSeconds: 1, repeat: false }
    expect(axisChangeWeight(change, 0, fps)).toBe(0)
    expect(axisChangeWeight(change, 80, fps)).toBe(0)
    expect(axisChangeWeight(change, 100, fps)).toBe(0.5)
    expect(axisChangeWeight(change, 120, fps)).toBe(1)
    expect(axisChangeWeight(change, 10_000, fps)).toBe(1)
    expect(axisChangeWeight({ ...change, blendSeconds: 0 }, 79, fps)).toBe(0)
    expect(axisChangeWeight({ ...change, blendSeconds: 0 }, 80, fps)).toBe(1)
  })

  it('alternates when repeating, holding each axis', () => {
    const change = { to: 'unit' as const, atSeconds: 2, blendSeconds: 1, repeat: true }
    expect([0, 79, 100, 120, 199, 220, 240, 319, 340].map((frame) => axisChangeWeight(change, frame, fps)))
      .toEqual([0, 0, 0.5, 1, 1, 0.5, 0, 0, 0.5])
  })

  it('samples the old axis, the new axis, and a mix in between', () => {
    const colors = [{ r: 1, g: 0, b: 0 }, { r: 0, g: 0, b: 1 }]
    const base = { ...createDefaultEffectPreset('full-on'), color: { mode: 'gradient' as const, axis: 'strip' as const, colors } }
    const changing = { ...base, color: { ...base.color, axisChange: { to: 'unit' as const, atSeconds: 1, blendSeconds: 1, repeat: false } } }
    const unit = { ...base, color: { ...base.color, axis: 'unit' as const } }
    // LED 0 of unit 9: red on the strip axis, blue on the unit axis.
    const context = createEffectContext(0, fps, 0, 156, 8, 9)
    expect(sampleEffect(changing, context, 0)).toEqual(sampleEffect(base, context))
    expect(sampleEffect(changing, context, 80)).toEqual(sampleEffect(unit, context))
    const middle = sampleEffect(changing, context, 60)
    expect(middle.r).toBeCloseTo(0.5, 10)
    expect(middle.b).toBeCloseTo(0.5, 10)
  })
})

describe('unit-chase', () => {
  const fps = 40
  const level = (unit: number, frame: number, parameters: Record<string, number> = {}) => unitChase.sample(
    createEffectContext(frame, fps, 10, 78, unit, 9), { ...createDefaultEffectPreset('unit-chase').parameters, ...parameters },
  ).r
  const lit = (frame: number) => Array.from({ length: 9 }, (_, unit) => unit).filter((unit) => level(unit, frame) > 0)

  it('runs left to right, goes dark, then closes in from both sides and holds the centre', () => {
    // 預設：每步 20 影格、全暗 20、中間停留 80、結尾全暗 20 → 一輪 400 影格。
    // Defaults: 20-frame steps, 20 dark, 80 hold, 20 end dark -> a 400-frame round.
    expect(getEffectCompletion(createDefaultEffectPreset('unit-chase'), fps, 9)?.frames).toBe(400)
    expect(lit(0)).toEqual([0])
    expect(lit(19)).toEqual([0])
    expect(lit(20)).toEqual([1])
    expect(lit(179)).toEqual([8])
    expect(lit(180)).toEqual([])
    expect(lit(200)).toEqual([0, 8])
    expect(lit(220)).toEqual([1, 7])
    expect(lit(260)).toEqual([3, 5])
    expect(lit(280)).toEqual([4])
    expect(lit(379)).toEqual([4])
    expect(lit(380)).toEqual([])
    expect(lit(400)).toEqual([0])
    expect(level(4, 300)).toBe(1)
  })

  it('crossfades between steps and keeps one shared schedule', () => {
    expect(level(0, 20, { fadeSeconds: 0.25 })).toBeCloseTo(0.9, 10)
    expect(level(1, 20, { fadeSeconds: 0.25 })).toBeCloseTo(0.1, 10)
    expect(level(1, 29, { fadeSeconds: 0.25 })).toBe(1)
    expect(ignoresWeatherTiming('unit-chase')).toBe(true)
    expect(ignoresWeatherTiming('full-on')).toBe(false)
    expect(getVariableParameters('unit-chase')).toEqual([])
  })
})

describe('unit-random', () => {
  const fps = 40
  const parameters = createDefaultEffectPreset('unit-random').parameters
  const level = (unit: number, frame: number) =>
    unitRandom.sample(createEffectContext(frame, fps, 10, 78, unit, 9), parameters).r
  // 預設一台 = 停留 40 + 淡出 40 + 全暗 8 = 88 影格。 / Default turn = 40 hold + 40 fade out + 8 dark = 88 frames.
  const slot = 88

  it('lights exactly one unit per turn, fading out before the next', () => {
    expect(getEffectCompletion(createDefaultEffectPreset('unit-random'), fps, 9)?.frames).toBe(slot * 9)
    for (let turn = 0; turn < 40; turn += 1) {
      const lit = Array.from({ length: 9 }, (_, unit) => unit).filter((unit) => level(unit, turn * slot) > 0)
      expect(lit).toHaveLength(1)
      const [unit] = lit
      expect(level(unit, turn * slot + 39)).toBe(1)
      expect(level(unit, turn * slot + 60)).toBeCloseTo(1 - 21 / 40, 10)
      expect(level(unit, turn * slot + 80)).toBe(0)
    }
  })

  it('visits every unit once per round and never repeats a unit back to back', () => {
    let previous = -1
    for (let round = 0; round < 50; round += 1) {
      const order = Array.from({ length: 9 }, (_, turn) =>
        Array.from({ length: 9 }, (_, unit) => unit).find((unit) => unitTurn(round, unit, 9) === turn))
      expect(new Set(order).size).toBe(9)
      for (const unit of order) {
        expect(unit).not.toBe(previous)
        previous = unit!
      }
    }
    expect(ignoresWeatherTiming('unit-random')).toBe(true)
    expect(getVariableParameters('unit-random')).toEqual([])
  })
})

describe('roulette-ring', () => {
  const fps = 40
  const parameters = createDefaultEffectPreset('roulette-ring').parameters
  const level = (unit: number, frame: number, led = 39) =>
    rouletteRing.sample(createEffectContext(frame, fps, led, 78, unit, 9), parameters).r
  const litUnits = (frame: number, led = 39) =>
    Array.from({ length: 9 }, (_, unit) => unit).filter((unit) => level(unit, frame, led) > 0)

  it('bounces one unit at a time, slowing down, and stops on the centre unit', () => {
    const visits: { unit: number; frames: number }[] = []
    let frame = 0
    while (visits.length < 37) {
      const lit = litUnits(frame)
      expect(lit).toHaveLength(1)
      if (visits.at(-1)?.unit === lit[0] && visits.length > 0) visits.at(-1)!.frames += 1
      else visits.push({ unit: lit[0], frames: 1 })
      frame += 1
      if (frame > 4000) break
    }
    // 預設來回 4 趟：1→9→1→9→1，再走到 5。 / Four sweeps by default: 1→9→1→9→1, then on to 5.
    const sweep = [1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3, 2, 1, 0]
    expect(visits.map((visit) => visit.unit)).toEqual([0, ...sweep, ...sweep, 1, 2, 3, 4])
    const steps = visits.slice(0, -1).map((visit) => visit.frames)
    expect(steps[0]).toBe(2)
    expect(steps.at(-1)).toBeGreaterThanOrEqual(23)
    for (let index = 1; index < steps.length; index += 1) expect(steps[index]).toBeGreaterThanOrEqual(steps[index - 1])
  })

  it('darkens the centre unit from the middle out, keeps the rim LED, then spreads the rim outward and fades', () => {
    const cycle = getEffectCompletion(createDefaultEffectPreset('roulette-ring'), fps, 9)!.frames
    const { dimStart } = rouletteTiming(parameters, fps, 9)
    expect(level(4, dimStart - 1, 38)).toBe(1)
    const dimEnd = dimStart + 3 * fps
    expect(level(4, dimStart + 60, 38)).toBe(0)
    expect(level(4, dimStart + 60, 5)).toBe(1)
    expect(level(4, dimEnd - 1, 1)).toBe(0)
    expect(level(4, dimEnd - 1, 0)).toBe(1)
    expect(level(4, dimEnd - 1, 77)).toBe(1)
    expect(litUnits(dimEnd - 1, 0)).toEqual([4])
    // 外圈每 6 影格向外擴散一台。 / The rim spreads one unit outward every 6 frames.
    expect(litUnits(dimEnd, 0)).toEqual([4])
    expect(litUnits(dimEnd + 6, 0)).toEqual([3, 4, 5])
    expect(litUnits(dimEnd + 24, 0)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
    expect(litUnits(dimEnd + 24, 39)).toEqual([])
    const glitchStart = dimEnd + 24 + 2 * fps
    expect(litUnits(glitchStart - 1, 0)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
    // 各台在 80 影格內隨機開始閃爍 48 影格，之後關閉；開始時間各不相同、每輪不同。
    // Each unit starts a 48-frame glitch at a random frame within 80, then stays off; starts differ per unit and round.
    const startsIn = (offset: number) => Array.from({ length: 9 }, (_, unit) => {
      let frame = offset + glitchStart
      while (level(unit, frame, 0) === 1 && frame < offset + glitchStart + 80 + 48) frame += 1
      return frame - offset - glitchStart
    })
    const first = startsIn(0)
    expect(new Set(first).size).toBeGreaterThan(3)
    expect(Math.max(...first)).toBeLessThanOrEqual(80)
    expect(startsIn(cycle)).not.toEqual(first)
    for (let unit = 0; unit < 9; unit += 1) {
      const window = Array.from({ length: 48 }, (_, offset) => level(unit, glitchStart + first[unit] + offset, 0))
      expect(window).toContain(0)
      expect(new Set(window.filter((value) => value !== 0))).toEqual(new Set([1]))
      expect(level(unit, glitchStart + first[unit] + 48, 0)).toBe(0)
    }
    expect(litUnits(glitchStart + 80 + 48, 0)).toEqual([])
    expect(cycle).toBe(glitchStart + 80 + 48 + 20)
    expect(litUnits(cycle)).toEqual([0])
    expect(ignoresWeatherTiming('roulette-ring')).toBe(true)
    expect(getVariableParameters('roulette-ring')).toEqual([])
  })
})

describe('defaults fitted to the strip length', () => {
  it('shrinks the periodic-leds gap so 12 lit LEDs fit 129', () => {
    const preset = createDefaultEffectPreset('periodic-leds', 129)
    expect(preset.parameters.litCount).toBe(12)
    expect(preset.parameters.darkGap).toBe(10)
    expect((preset.parameters.litCount - 1) * (preset.parameters.darkGap + 1)).toBeLessThan(129)
    expect(createDefaultEffectPreset('periodic-leds').parameters.darkGap).toBe(12)   // reference default unchanged
    expect(fitParametersToLedCount('random-leds', { litCount: 200 }, 129).litCount).toBe(129)
  })
})
