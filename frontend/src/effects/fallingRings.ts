import { sampleGradient } from './color'
import {
  EFFECT_SCHEMA_VERSION, clamp01, scaleRgb, type EffectColor, type EffectModule, type EffectSampleContext, type RgbColor,
} from './contract'

// 墜落光環：每隔一段時間在頂部（半徑 0）生成一個環，往底部（半徑 1）落下；加速程度 2 時像自由落體，一開始慢、越落越快。
// 環心沿半圓走，所以剛生成時是頂部的一個點、慢慢擴大成一圈，再往下掉。只看影格與燈點位置，前後端可逐格重算。
// falling-rings: every interval a ring is born at the top (radius 0) and falls to the bottom (radius 1); with
// acceleration 2 it moves like a free fall, slow at first and ever faster. The centre travels along the arc, so a new
// ring starts as a point at the top and widens before it drops. Frame and LED position only, so any frame stands alone.
// 環是無止盡的一串（第 0 格之前生成的也在落），所以畫面以「一輪」為週期：依次數播放時影格取餘數也不會跳。
// The rings are an endless stream (those born before frame 0 are falling too), so the picture repeats every cycle
// and count playback, which wraps the frame, has no seam.

const DEFAULTS = {
  fallSeconds: 2.5, intervalSeconds: 0.8, acceleration: 1, ringWidth: 3, trailLength: 12, colorMode: 0,
}

export type FallingRing = { ring: number; value: number }

type Timing = { fall: number; interval: number }

export function fallingRingsTiming(parameters: Readonly<Record<string, number>>, fps: number): Timing {
  return {
    fall: Math.max(1, Math.round((parameters.fallSeconds ?? DEFAULTS.fallSeconds) * fps)),
    interval: Math.max(1, Math.round((parameters.intervalSeconds ?? DEFAULTS.intervalSeconds) * fps)),
  }
}

/**
 * 一輪（影格）：一個生成間隔；漸層每環一色時是每個顏色各一個環，讓環的顏色在循環接縫不跳。
 * One cycle (frames): one interval; with one gradient colour per ring, one ring per colour, so colours never jump
 * at the wrap.
 */
export function fallingRingsCycle(parameters: Readonly<Record<string, number>>, fps: number, color?: EffectColor): number {
  const rings = color?.mode === 'gradient' && (parameters.colorMode ?? DEFAULTS.colorMode) === 0 ? color.colors.length : 1
  return fallingRingsTiming(parameters, fps).interval * Math.max(1, rings)
}

/**
 * 這顆燈最亮的那個環（編號從 0 起、亮度 0..1）；沒有環時為 null。同樣亮時取較早生成的環。
 * The strongest ring at this LED (ring n is born at frame n × interval, n may be negative; value 0..1), or null.
 * On a tie the older ring wins.
 */
export function strongestFallingRing(
  context: EffectSampleContext, parameters: Readonly<Record<string, number>>,
): FallingRing | null {
  const { fall, interval } = fallingRingsTiming(parameters, context.controllerFps)
  const acceleration = Math.max(1, parameters.acceleration ?? DEFAULTS.acceleration)
  const half = Math.max(1, parameters.ringWidth ?? DEFAULTS.ringWidth) / 2
  const trail = Math.max(0, parameters.trailLength ?? DEFAULTS.trailLength)
  const step = context.ledCount <= 1 ? 1 : 2 / (context.ledCount - 1)
  const frame = Math.max(0, context.controllerFrame)
  const radius = context.normalizedRadius
  // 只看環心落在 (半徑 − 前緣, 半徑 + 環寬一半 + 拖尾) 的環：由環心位置反推年齡範圍，前後各多看一個。
  // Only rings whose centre lies within reach of this LED: invert the position to an age range, one spare each side.
  const nearest = Math.max(0, radius - (half + 0.5) * step)
  const farthest = radius + (half + 0.5 + trail) * step
  const youngest = fall * nearest ** (1 / acceleration)
  const oldest = fall * farthest ** (1 / acceleration)
  const first = Math.ceil((frame - oldest) / interval) - 1
  const last = Math.min(Math.floor(frame / interval), Math.floor((frame - youngest) / interval) + 1)
  let best: FallingRing | null = null
  for (let ring = first; ring <= last; ring += 1) {
    const age = frame - ring * interval
    if (age < 0) continue
    // 環心（半徑座標）：(年齡 / 落下時間)^加速程度，落到底後繼續往外，讓拖尾也離開。
    // Centre (radius): (age / fall)^acceleration; past the bottom it keeps going so the trail leaves too.
    const centre = (age / fall) ** acceleration
    const offset = (radius - centre) / step
    // 環本身：寬 ringWidth 顆，邊緣一顆線性。 / The ring: ringWidth LEDs wide, one-LED linear edges.
    let value = clamp01(half + 0.5 - Math.abs(offset))
    if (offset < 0 && trail > 0) {
      // 上方的拖尾：離環越遠越暗（平方）。 / The trail above it, fading (squared) away from the ring.
      const fade = clamp01(1 - Math.max(0, -offset - half) / trail)
      value = Math.max(value, fade * fade)
    }
    if (value > 0 && (best === null || value > best.value)) best = { ring, value }
  }
  return best
}

export const fallingRings: EffectModule = {
  completion: {
    label: '每個顏色各生成一個環（每環一色時；否則一個環）',
    frames: (parameters, fps, _unitCount, color) => fallingRingsCycle(parameters, fps, color),
  },
  manifest: {
    schemaVersion: EFFECT_SCHEMA_VERSION,
    id: 'falling-rings',
    label: '墜落光環',
    description: '每隔「生成間隔」在頂部生成一個光環：先是頂部的一個點、擴大成一圈，再往底部持續落下（預設等速；加速程度調高時一開始慢、越落越快，2 像自由落體），上方拖著漸暗的尾巴，落到底後離開。環是連續不斷的（一開始就有環在落）。生成間隔比落下時間短時，同時會有好幾個環在落。漸層配色 0：每個環輪流用漸層的下一色；1：依拖尾變色（第一色是環、尾巴漸漸變成最後一色）；2：依漸層方向。',
    parameters: [
      { key: 'fallSeconds', label: '落下時間', unit: 's', min: 0.25, max: 10, step: 0.25, defaultValue: DEFAULTS.fallSeconds },
      { key: 'intervalSeconds', label: '生成間隔', unit: 's', min: 0.1, max: 10, step: 0.05, defaultValue: DEFAULTS.intervalSeconds },
      { key: 'acceleration', label: '加速程度', unit: '1 等速／2 自由落體', min: 1, max: 4, step: 0.25, defaultValue: DEFAULTS.acceleration },
      { key: 'ringWidth', label: '環寬', unit: '顆', min: 1, max: 20, step: 1, defaultValue: DEFAULTS.ringWidth },
      { key: 'trailLength', label: '拖尾長度', unit: '顆', min: 0, max: 60, step: 1, defaultValue: DEFAULTS.trailLength },
      { key: 'colorMode', label: '漸層配色', unit: '0 每環一色／1 依拖尾／2 依方向', min: 0, max: 2, step: 1, defaultValue: DEFAULTS.colorMode },
    ],
  },

  sample(context, parameters) {
    const value = strongestFallingRing(context, parameters)?.value ?? 0
    return { r: value, g: value, b: value }
  },
  // 0：第 k 個環取第 k 色（輪流）；1：依拖尾取色；2：照一般的漸層方向。
  // 0: ring k takes colour k (cycling); 1: colour by trail; 2: the usual gradient axis.
  gradientColor(context, parameters, colors) {
    const mode = parameters.colorMode ?? DEFAULTS.colorMode
    if (mode === 2) return null
    const strongest = strongestFallingRing(context, parameters)
    if (strongest === null) return { r: 0, g: 0, b: 0 }
    const color: RgbColor = mode === 0
      ? colors[((strongest.ring % colors.length) + colors.length) % colors.length]
      : sampleGradient(colors, 1 - strongest.value, false)
    return scaleRgb(color, strongest.value)
  },
}
