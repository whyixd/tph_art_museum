import type { EffectPreset, RgbColor } from './effects'
import type { FixturePreset } from './fixtures'
import type { SequenceDocument, SequenceStep } from './simulation/sequence'
import type { BeatMap, ShowDocument, ShowStart, ShowTransition } from './simulation/show'

/**
 * 後端 Sequence v2：每段 spinner（轉燈）＋選填 ball／wash（球燈／洗牆燈，省略 = 全暗）。
 * 前端內部仍用 v1 形狀（step.preset = 轉燈），球燈／洗牆燈放在 step.fixtures 原樣保留，M7 再提供編輯。
 * Backend Sequence v2: spinner plus optional ball / wash per step (omitted = dark). The frontend keeps its v1 shape
 * internally (step.preset = spinner) and carries ball / wash through step.fixtures untouched until M7 edits them.
 */
export type BackendSequenceStep = {
  id: number
  spinner: EffectPreset
  ball?: FixturePreset
  wash?: FixturePreset
  playback: SequenceStep['playback']
  transition: SequenceStep['transition']
}

export type BackendSequenceDocument = {
  schemaVersion: 2
  ending: SequenceDocument['ending']
  steps: BackendSequenceStep[]
}

export function fromBackendSequence(document: SequenceDocument | BackendSequenceDocument): SequenceDocument {
  if (document.schemaVersion === 1) return document
  return {
    schemaVersion: 1,
    ending: document.ending,
    steps: document.steps.map(({ id, spinner, ball, wash, playback, transition }) => ({
      id, preset: spinner, playback, transition,
      ...(ball || wash ? { fixtures: { ...(ball ? { ball } : {}), ...(wash ? { wash } : {}) } } : {}),
    })),
  }
}

export function toBackendSequence(document: SequenceDocument): BackendSequenceDocument {
  return {
    schemaVersion: 2,
    ending: document.ending,
    steps: document.steps.map(({ id, preset, playback, transition, fixtures }) => ({
      id, spinner: preset, ...fixtures, playback, transition,
    })),
  }
}

function withInternalSequence(state: BackendSequenceState): BackendSequenceState {
  return { ...state, sequence: fromBackendSequence(state.sequence as SequenceDocument | BackendSequenceDocument) }
}

export type BackendFixtureGroup = 'ball' | 'wash'

export type BackendState = {
  revision: number
  /** The spinner's single-effect preset. */
  preset: EffectPreset
  /** enabled／value：有任何一台在轉；units：每台是否轉動（index = 編號 − 1，舊後端沒有）。 / enabled: any unit runs; units: per unit. */
  /**
   * waiting：每台要轉但還在排隊（等前一次緩停結束、依控箱分區）的剩餘秒數（null = 沒有在等；舊後端沒有）。
   * waiting: per unit, seconds until a held start is sent (null = not held; missing on old backends).
   */
  motor: {
    channel: number; enabled: boolean; value: number; units?: boolean[]; waiting?: (number | null)[]
    /** 同時啟動多台時依控箱分批（false = 全部一起）；staggerAvailable：設定檔有控箱分組才有差別。舊後端沒有。 */
    /** Starts spread by control box (false: all together); staggerAvailable: groups are configured. Missing on old backends. */
    stagger?: boolean; staggerAvailable?: boolean
  }
  /** true：全部燈光關閉（轉燈、球燈、洗牆燈送全黑；舊後端沒有）。 / true: every light sends black (missing on old backends). */
  blackout?: boolean
  /** 各群組是否關燈（舊後端沒有）。 / Whether each group is off (missing on old backends). */
  blackoutGroups?: Record<BlackoutGroup, boolean>
  /** 總亮度 0..1（轉燈、球燈、洗牆燈；舊後端沒有）。 / Master level 0..1 for every light (missing on old backends). */
  masterLevel?: number
  output: {
    ip: string
    universe: number
    fps: number
    rpm: number
    unitId: number
    unitCount: number
    // 舊版後端沒有以下欄位。 / Older backends omit the fields below.
    pixels?: number
    pixelRotation?: number
  }
  /** Ball / wash: fixture count and single-effect preset (null = dark). Missing on older backends. */
  fixtures?: Record<BackendFixtureGroup, { count: number; preset: FixturePreset | null }>
}

/** Single-effect document: only the groups given change; null turns a fixture group off. */
export type PresetDocument = { spinner?: EffectPreset; ball?: FixturePreset | null; wash?: FixturePreset | null }

export type BackendSequenceState = {
  revision: number
  sequence: SequenceDocument
  playbackMode: 'sequence' | 'single'
  output: { fps: number; rpm: number; unitCount: number }
}

async function readState<T>(response: Response): Promise<T> {
  let body: T & { error?: string }
  try {
    body = await response.json() as T & { error?: string }
  } catch {
    throw new Error('無法讀取後端回應（HTTP ' + response.status + '）')
  }
  if (!response.ok) throw new Error(body.error ?? '後端回應 ' + response.status)
  return body
}

export async function getBackendState(): Promise<BackendState> {
  return readState<BackendState>(await fetch('/api/state', { cache: 'no-store' }))
}

export async function applyBackendPreset(preset: EffectPreset | PresetDocument): Promise<BackendState> {
  return readState<BackendState>(await fetch('/api/preset', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(preset),
  }))
}

export type PatchPosition = { x?: number; y?: number; z?: number }

export type BackendPatch = {
  spinners: { unitId: number; ip: string; universes: number[]; position?: PatchPosition | null }[]
  /** Every unit's layout position (index = unit - 1). */
  spinnerPositions?: (PatchPosition | null)[]
  /** 燈桿（x、y、頂端 z）。 / Poles (x, y, top z). */
  poles?: PatchPosition[]
  nodes: { name: string; ip: string; universe: number }[]
  fixtures: Record<BackendFixtureGroup, {
    id: number; node: string; ip: string; universe: number; address: number; lastChannel: number
    profile: string; channels: string[]; position: PatchPosition | null
  }[]>
}

// 舊版後端沒有這個 API，回 null。 / Older backends lack this API; returns null.
export async function getBackendPatch(): Promise<BackendPatch | null> {
  const response = await fetch('/api/patch', { cache: 'no-store' })
  if (response.status === 404) return null
  return readState<BackendPatch>(response)
}

/** 輸出迴圈的影格時間（最近一個 60 秒區間）。 / Output loop frame timing over the last 60 s window. */
/**
 * Art-Net 狀態：sending 送出中；waiting = 本機沒有來源位址（例如 eth0 沒接線），暫停中、位址回來後自動開始。
 * --api-only 時沒有這個欄位。 / Art-Net state; waiting = the source address is not on this host. Absent with --api-only.
 */
export type ArtnetLink = { state: 'sending' | 'waiting'; sourceIp: string | null }

export type OutputStats = { artnet?: ArtnetLink } & (
  | { active: false }
  | {
    active: true
    partial?: true
    windowSeconds: number
    frames: number
    skippedFrames: number
    renderMs: { avg: number; max: number }
    budgetMs: number
  }
)

export async function getOutputStats(): Promise<OutputStats | null> {
  const response = await fetch('/api/output', { cache: 'no-store' })
  if (response.status === 404) return null
  return readState<OutputStats>(response)
}

export type FixtureColorTest = Partial<Record<BackendFixtureGroup, UnitColorTest>>

export async function getFixtureColorTest(): Promise<FixtureColorTest | null> {
  const response = await fetch('/api/test/fixtures', { cache: 'no-store' })
  if (response.status === 404) return null
  return readState<FixtureColorTest>(response)
}

export async function setFixtureColorTest(
  group: BackendFixtureGroup, colors: (RgbColor | null)[], seconds: number | null,
): Promise<FixtureColorTest> {
  return readState<FixtureColorTest>(await fetch('/api/test/fixtures', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ group, colors, seconds }),
  }))
}

export async function clearFixtureColorTest(): Promise<FixtureColorTest> {
  return readState<FixtureColorTest>(await fetch('/api/test/fixtures', { method: 'DELETE' }))
}

/** 全部（units 省略）或指定轉燈的馬達轉動／停止。 / Start or stop every unit, or only the given unit ids. */
export async function setBackendMotor(enabled: boolean, units?: number[]): Promise<BackendState> {
  return readState<BackendState>(await fetch('/api/motor', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(units ? { enabled, units } : { enabled }),
  }))
}

/** 啟動方式：依控箱分區（true）或全部一起（false）；不改變馬達的轉動／停止。 / Staggered by control box, or all together. */
export async function setBackendMotorStagger(stagger: boolean): Promise<BackendState> {
  return readState<BackendState>(await fetch('/api/motor', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stagger }),
  }))
}

/** 總亮度 0..1：轉燈、球燈、洗牆燈一起調暗；馬達不受影響。 / Master level 0..1 for every light; motors untouched. */
export async function setBackendMasterLevel(level: number): Promise<BackendState> {
  return readState<BackendState>(await fetch('/api/master', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ level }),
  }))
}

/** 全部關燈（轉燈、球燈、洗牆燈送全黑）或恢復；馬達不受影響。 / All lights off or back on; motors untouched. */
export type BlackoutGroup = 'spinner' | 'ball' | 'wash'

/** groups 省略 = 三種燈全部；有給時只動這些群組。 / groups omitted: every light; otherwise only those groups. */
export async function setBackendBlackout(enabled: boolean, groups?: BlackoutGroup[]): Promise<BackendState> {
  return readState<BackendState>(await fetch('/api/blackout', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(groups ? { enabled, groups } : { enabled }),
  }))
}

export async function getBackendSequence(): Promise<BackendSequenceState> {
  return withInternalSequence(await readState<BackendSequenceState>(await fetch('/api/sequence', { cache: 'no-store' })))
}

export async function saveBackendSequence(sequence: SequenceDocument): Promise<BackendSequenceState> {
  return withInternalSequence(await readState<BackendSequenceState>(await fetch('/api/sequence', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(toBackendSequence(sequence)),
  })))
}

// 從第 0 影格重播後端已儲存的串接或已套用的效果。 / Replay the saved sequence or applied preset from frame 0.
export async function restartBackendPlayback(source: 'sequence' | 'single'): Promise<BackendSequenceState> {
  return withInternalSequence(await readState<BackendSequenceState>(await fetch('/api/playback/restart', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source }),
  })))
}

export type WeatherCategory = 'clear' | 'cloudy' | 'rain'

export type WeatherState = {
  enabled: boolean
  category: WeatherCategory | null
  temperatureC: number | null
  weatherCode: number | null
  observedAt: string | null
  updatedAt: string | null
  /** v0.1.10（含）以前的降水延遲；之後一律為 0。 / Rain delays up to v0.1.10; always 0 since. */
  startPhases: number[]
  frameStep: number
  color: import('./effects').EffectColor | null
  generation: number
  error: string | null
  override: { category: WeatherCategory; temperatureC: number; remainingSeconds: number } | null
  real: { category: WeatherCategory | null; temperatureC: number | null }
  thresholds: number[]
  // 舊版後端沒有以下欄位。 / Older backends omit the fields below.
  source?: 'local' | 'visit' | 'override'
  visit?: { name: string; category: WeatherCategory; temperatureC: number; observedAt: string | null } | null
  /** v0.1.7（含）以前：整點後等這一輪播完才造訪。 / Up to v0.1.7: the hourly visit waited for the round to end. */
  visits?: { count: number; pending?: boolean; next: string; names?: string[] } | null
  /** 天氣分類效果（多雲錯開、雨天線條）等下一段才套用。 / The weather category effects wait for the next step. */
  categoryPending?: boolean
}

export async function getWeatherState(): Promise<WeatherState | null> {
  const state = await readState<WeatherState>(await fetch('/api/weather', { cache: 'no-store' }))
  return state.enabled ? state : null
}

export async function setWeatherOverride(category: WeatherCategory, temperatureC: number): Promise<WeatherState> {
  return readState<WeatherState>(await fetch('/api/weather/override', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ category, temperatureC }),
  }))
}

// 測試：立即造訪清單中的地點（播一輪後回到當地）。 / Test: visit a listed location now for one round.
export async function startWeatherVisit(index: number): Promise<WeatherState> {
  return readState<WeatherState>(await fetch('/api/weather/visit', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ index }),
  }))
}

export async function endWeatherVisit(): Promise<WeatherState> {
  return readState<WeatherState>(await fetch('/api/weather/visit', { method: 'DELETE' }))
}

export async function clearWeatherOverride(): Promise<WeatherState> {
  return readState<WeatherState>(await fetch('/api/weather/override', { method: 'DELETE' }))
}

export type UnitColorTest = {
  active: boolean
  /** 每台一色；null 表示該台照常播放。 / One color per unit; null plays normally. */
  colors: (RgbColor | null)[] | null
  /** null：手動結束。 / null: until ended manually. */
  remainingSeconds: number | null
}

// 舊版後端沒有這個 API，回 null。 / Older backends lack this API; returns null.
export async function getUnitColorTest(): Promise<UnitColorTest | null> {
  const response = await fetch('/api/test/units', { cache: 'no-store' })
  if (response.status === 404) return null
  return readState<UnitColorTest>(response)
}

export async function setUnitColorTest(colors: (RgbColor | null)[], seconds: number | null): Promise<UnitColorTest> {
  return readState<UnitColorTest>(await fetch('/api/test/units', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ colors, seconds }),
  }))
}

export async function clearUnitColorTest(): Promise<UnitColorTest> {
  return readState<UnitColorTest>(await fetch('/api/test/units', { method: 'DELETE' }))
}

export type WeatherPaletteBand = { belowC: number | null; colors: RgbColor[] }

export type WeatherPalette = {
  schemaVersion: 1
  axis: 'strip' | 'radius'
  bands: WeatherPaletteBand[]
}

export async function getWeatherPalette(): Promise<WeatherPalette> {
  return readState<WeatherPalette>(await fetch('/api/weather/palette', { cache: 'no-store' }))
}

export async function saveWeatherPalette(palette: WeatherPalette): Promise<WeatherPalette> {
  return readState<WeatherPalette>(await fetch('/api/weather/palette', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(palette),
  }))
}

export type PlaybackTransition = {
  kind: 'crossfade' | 'fade-black' | 'unit-fade-black' | 'unit-breathe-black'
  fromIndex: number
  elapsed: number
  frames: number
}

type ActivePlaybackBase = {
  active: true
  restart: number
  fps: number
  ageMs: number
  frame: number
  /** 單色測試進行中才有：每台一色或 null。 / Only during a unit colour test: one color or null per unit. */
  unitColors?: (RgbColor | null)[]
  /** 球燈／洗牆燈單色測試進行中才有。 / Only during a fixture colour test. */
  fixtureColors?: Partial<Record<BackendFixtureGroup, (RgbColor | null)[]>>
  /** 全部關燈中才有（unitColors／fixtureColors 此時全黑）。 / Only during a blackout (the colours above are then black). */
  blackout?: true
  /** 有群組關燈時才有：關燈的群組。 / Only while some groups are off: which ones. */
  blackoutGroups?: BlackoutGroup[]
  /** 待機中才有（全場播風流）。 / Only in standby (wind-flow everywhere). */
  standby?: true
  /** 總亮度 0..1（舊後端沒有）。 / Master level 0..1 (missing on old backends). */
  masterLevel?: number
}

export type SequencePlayback = ActivePlaybackBase & {
  mode: 'sequence'
  sequenceFrame: number
  totalFrames: number
  ending: 'hold' | 'loop' | 'fade-black'
  loopIteration: number
  ended: boolean
  endFade: { elapsed: number; frames: number } | null
  step: {
    index: number
    id: number
    effectId: import('./effects').EffectId
    elapsed: number
    duration: number
    repeat: { current: number; total: number } | null
  }
  transition: PlaybackTransition | null
}

export type SinglePlayback = ActivePlaybackBase & {
  mode: 'single'
  effectId: import('./effects').EffectId
  cycle: { current: number; elapsed: number; frames: number } | null
}

/** 演出播放中：位置欄位同串接，另附曲目資訊。 / A show playing: sequence-style position plus the track. */
export type ShowPlayback = Omit<SequencePlayback, 'mode'> & {
  mode: 'show'
  show: { id: string; title: string; trackId: string; durationSeconds: number; totalFrames: number; loop: boolean }
}

export type BackendPlayback = { active: false } | SequencePlayback | SinglePlayback | ShowPlayback

// null：後端版本沒有此 API（v0.1.1 以前）。 / null: the backend predates this API.
export async function getBackendPlayback(): Promise<BackendPlayback | null> {
  const response = await fetch('/api/playback', { cache: 'no-store' })
  if (response.status === 404) return null
  return readState<BackendPlayback>(response)
}

export type AudioTrack = {
  id: string
  title: string
  /** WAV 檔名；內建節拍器為 null。 / WAV file name; null for the built-in metronome. */
  file: string | null
  durationSeconds: number
  tempo: number | null
  beatCount: number
  beatsPerBar: number
  /** 音檔是否在 Pi 上。 / Whether the WAV file is on the host. */
  available: boolean
  /** 是否已預載進記憶體（舊版後端沒有）。 / Whether it is preloaded into memory (absent on older backends). */
  loaded?: boolean
  /** 拍點是否經前端修正（M14）。 / Whether the beats were corrected in the frontend (M14). */
  edited?: boolean
}

export type AudioState = {
  available: boolean
  error: string | null
  device: { requested: string | null; name: string | null }
  calibration: { offsetMs: number; savedOffsetMs: number; maxOffsetMs: number }
  /** 音效卡緩衝（ms）、啟動後斷音次數；舊後端沒有。 / Sound card buffer (ms), drop-outs since start; absent on old backends. */
  bufferMs?: number | null
  underflows?: number
  tracks: AudioTrack[]
  playing: {
    trackId: string
    /** null：尚未開始出聲。 / null: not heard yet. */
    positionSeconds: number | null
    durationSeconds: number
    loop: boolean
    flash: boolean
    beatIndex: number | null
  } | null
}

// 舊版後端沒有音訊 API，回 null。 / Older backends lack the audio API; returns null.
export async function getAudioState(): Promise<AudioState | null> {
  const response = await fetch('/api/audio', { cache: 'no-store' })
  if (response.status === 404) return null
  return readState<AudioState>(response)
}

export async function playAudio(request: { trackId: string; startSeconds?: number; loop?: boolean; flash?: boolean }): Promise<AudioState> {
  return readState<AudioState>(await fetch('/api/audio/play', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  }))
}

export async function stopAudio(): Promise<AudioState> {
  return readState<AudioState>(await fetch('/api/audio/play', { method: 'DELETE' }))
}

/** save: false 只即時套用（給試調），true 也寫入檔案。 / save: false applies live only; true also writes the file. */
export async function setAudioCalibration(offsetMs: number, save: boolean): Promise<AudioState> {
  return readState<AudioState>(await fetch('/api/audio/calibration', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ offsetMs, save }),
  }))
}

// ── 演出（M12） / Shows (M12) ──

export type BackendShowSection = {
  id: number
  start: ShowStart
  spinner: EffectPreset
  ball?: FixturePreset
  wash?: FixturePreset
  /** 某幾台轉燈改用別的效果（燈台編號從 1 起）。 / Spinners playing another effect (unit numbers from 1). */
  overrides?: { units: number[]; spinner: EffectPreset }[]
  transition: ShowTransition
}

export type BackendShowDocument = Omit<ShowDocument, 'sections'> & { sections: BackendShowSection[] }

export function fromBackendShow(document: BackendShowDocument): ShowDocument {
  return {
    ...document,
    sections: document.sections.map(({ id, start, spinner, ball, wash, overrides, transition }) => ({
      id, start, preset: spinner, transition,
      ...(ball || wash ? { fixtures: { ...(ball ? { ball } : {}), ...(wash ? { wash } : {}) } } : {}),
      ...(overrides?.length ? { overrides: overrides.map(({ units, spinner: preset }) => ({ units, preset })) } : {}),
    })),
  }
}

export function toBackendShow(document: ShowDocument): BackendShowDocument {
  return {
    ...document,
    sections: document.sections.map(({ id, start, preset, fixtures, overrides, transition }) => ({
      id, start, spinner: preset, ...fixtures,
      // 沒選任何轉燈的覆寫不存。 / Overrides without units are not saved.
      ...(overrides?.some((override) => override.units.length)
        ? { overrides: overrides.filter((override) => override.units.length).map(({ units, preset: spinner }) => ({ units: [...units].sort((a, b) => a - b), spinner })) }
        : {}),
      transition,
    })),
  }
}

export type ShowsState = {
  revision: number
  shows: ShowDocument[]
  /** 無法編譯的演出（例如拍點檔不見了）。 / Shows that do not compile (e.g. a missing beat map). */
  errors: Record<string, string>
  playing: {
    showId: string
    trackId: string
    /** 沒有音效卡時以系統時鐘無聲播放。 / Without a sound card the show runs silently on the system clock. */
    silent: boolean
    positionSeconds: number
    durationSeconds: number
    loop: boolean
  } | null
  /** 馬達已啟動、演出還在等延後時間；沒有在等時不存在。 / Motors started, the show still waiting out its delay. */
  starting?: { showId: string; remainingSeconds: number }
}

/** 播放演出時同時啟動全部馬達，演出延後 delaySeconds 開始。 / Start every motor with the show, the show delaySeconds later. */
export type ShowMotorOptions = { startMotors: boolean; delaySeconds: number }
export const SHOW_DELAY_MAX_SECONDS = 120

async function readShows(response: Response): Promise<ShowsState> {
  const state = await readState<Omit<ShowsState, 'shows'> & { shows: BackendShowDocument[] }>(response)
  return { ...state, shows: state.shows.map(fromBackendShow) }
}

// 舊版後端沒有演出 API，回 null。 / Older backends lack the show API; returns null.
export async function getShows(): Promise<ShowsState | null> {
  const response = await fetch('/api/shows', { cache: 'no-store' })
  if (response.status === 404) return null
  return readShows(response)
}

export async function saveShow(show: ShowDocument): Promise<ShowsState> {
  return readShows(await fetch(`/api/shows/${encodeURIComponent(show.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(toBackendShow(show)),
  }))
}

export async function deleteShow(id: string): Promise<ShowsState> {
  return readShows(await fetch(`/api/shows/${encodeURIComponent(id)}`, { method: 'DELETE' }))
}

export async function playShow(showId: string, startSeconds = 0, motors?: ShowMotorOptions): Promise<ShowsState> {
  // 沒勾啟動馬達時不帶新欄位，舊後端照常收。 / Without startMotors the request stays as old backends expect.
  const extra = motors?.startMotors ? { startMotors: true, delaySeconds: motors.delaySeconds } : {}
  return readShows(await fetch('/api/show/play', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ showId, startSeconds, ...extra }),
  }))
}

export async function stopShow(): Promise<ShowsState> {
  return readShows(await fetch('/api/show/play', { method: 'DELETE' }))
}

export async function getBeatMap(trackId: string): Promise<BeatMap> {
  return readState<BeatMap>(await fetch(`/api/audio/tracks/${encodeURIComponent(trackId)}`, { cache: 'no-store' }))
}

/** 曲目的 WAV（給瀏覽器預覽）；不在主機上時回 null。 / The track's WAV for the browser preview; null when not on the host. */
export async function getTrackAudio(trackId: string): Promise<ArrayBuffer | null> {
  const response = await fetch(`/api/audio/tracks/${encodeURIComponent(trackId)}/wav`)
  if (response.status === 404) return null
  if (!response.ok) throw new Error('無法下載音檔（HTTP ' + response.status + '）')
  return response.arrayBuffer()
}

/** 儲存修正後的拍點（存在 Pi 的 preset/beat-edits/，優先於內建版本）。 / Save corrected beats (they override the shipped map). */
export async function saveBeatMap(beatMap: BeatMap): Promise<BeatMap> {
  return readState<BeatMap>(await fetch(`/api/audio/tracks/${encodeURIComponent(beatMap.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(beatMap),
  }))
}

/** 刪除修正、回到內建拍點。 / Drop the correction and use the shipped beat map again. */
export async function revertBeatMap(trackId: string): Promise<BeatMap> {
  return readState<BeatMap>(await fetch(`/api/audio/tracks/${encodeURIComponent(trackId)}`, { method: 'DELETE' }))
}

export type BackendWindGroupPreset = { parameters: Record<string, number>; colors: RgbColor[]; maxLevel?: number }
export type BackendWindPresets = { spinner: BackendWindGroupPreset; ball: BackendWindGroupPreset; wash: BackendWindGroupPreset }
export type BackendWindTarget = { speedMs: number; flowDeg: number; smoothingSeconds: number; gustiness: number }
/** 待機（全場播風流）、風流設定與測試風。 / Standby (wind-flow everywhere), the wind-flow presets and the test wind. */
export type BackendWind = {
  standby: boolean
  presets: BackendWindPresets
  target: BackendWindTarget
  /** 選擇的風力來源與實際使用的（rc.22 以前沒有）。 / Chosen and used wind source (absent up to rc.22). */
  source?: BackendWindSource
  using?: BackendWindSource
  /** 風力跟隨的目標（平滑前）。 / The target the wind follows, before smoothing. */
  effective?: BackendWindTarget
  calibration?: BackendWindCalibration
  /** null：config.toml 沒有座標，沒有 Open-Meteo。 / null: no coordinates in config.toml, no Open-Meteo. */
  openmeteo?: BackendOpenMeteoWind | null
  /** 後端目前使用的（平滑後）風力。 / The smoothed wind the backend is using. */
  wind: { speedMs: number; colorSpeedMs: number; flowDeg: number }
  warning: string | null
}
export type BackendWindSource = 'openmeteo' | 'test'
/** northDeg：場地 +x 的真北方位角；openmeteoScale：模型風速的倍率。 / +x's true bearing; the model speed factor. */
export type BackendWindCalibration = { northDeg: number; openmeteoScale: number }
export type BackendOpenMeteoWind = {
  latitude: number
  longitude: number
  intervalMinutes: number
  /** 10 m 模型風速（m/s，未換算）；還沒抓到時為 null。 / 10 m model speed, unscaled; null before the first fetch. */
  speedMs: number | null
  /** 風吹來的方向（真北方位）。 / Where the wind blows from (true bearing). */
  fromDeg: number | null
  gustMs: number | null
  /** 換算後（乘上倍率、轉成場地方向）。 / Converted (scaled, turned to the site). */
  scaledSpeedMs: number | null
  flowDeg: number | null
  /** Open-Meteo 的觀測時間（當地時間 ISO，無時區）。 / Observation time, local ISO without zone. */
  observedAt: string | null
  /** 抓到的時間（epoch 秒）。 / When it was fetched (epoch seconds). */
  fetchedAt: number | null
  /** 一小時內抓到的才算。 / Fetched within the hour. */
  fresh: boolean
  error: string | null
}

/** 舊後端沒有 /api/wind：回傳 null。 / null on backends without /api/wind. */
export async function getBackendWind(): Promise<BackendWind | null> {
  const response = await fetch('/api/wind')
  if (response.status === 404) return null
  return readState<BackendWind>(response)
}

async function putWind(path: string, body: unknown): Promise<BackendWind> {
  return readState<BackendWind>(await fetch(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

export const setBackendStandby = (enabled: boolean) => putWind('/api/wind/standby', { enabled })
export const setBackendWindPresets = (presets: BackendWindPresets) => putWind('/api/wind/presets', presets)
export const setBackendWindTarget = (target: BackendWindTarget) => putWind('/api/wind/target', target)
export const setBackendWindSource = (source: BackendWindSource) => putWind('/api/wind/source', { source })
export const setBackendWindCalibration = (calibration: BackendWindCalibration) => putWind('/api/wind/calibration', calibration)

/** 風速計測試讀取的設定。 / Anemometer test read settings. */
export type AnemometerProbeRequest = { port: string; baudrate: number; address: number; timeoutSeconds: number }
export type AnemometerProbeInfo = {
  /** 預設值（config.toml 的 [wind]；沒設序列埠時是偵測到的第一個）。 / Defaults ([wind], else the first port found). */
  defaults: AnemometerProbeRequest
  configured: boolean
  ports: string[]
  baudrates: number[]
}
export type AnemometerProbeKind = 'ok' | 'no-port' | 'open-failed' | 'no-response' | 'incomplete' | 'bad-frame' | 'exception'
/** 一次讀取的結果。 / The outcome of one read. */
export type AnemometerProbeResult = AnemometerProbeRequest & {
  ok: boolean
  kind: AnemometerProbeKind
  message: string
  detail: string | null
  sent: string
  received: string
  bytes: number
  roundTripMs: number | null
  noiseBytes: number
  registers: number[] | null
  values: {
    speedMs: number; beaufort: number; directionDeg: number; directionCode: number
    codeMatches: boolean; plausible: boolean
  } | null
}

/** 舊後端沒有測試讀取：回傳 null。 / null on backends without the test read. */
export async function getAnemometerProbe(): Promise<AnemometerProbeInfo | null> {
  const response = await fetch('/api/wind/probe')
  if (response.status === 404) return null
  return readState<AnemometerProbeInfo>(response)
}

/** 讀一次風速計（後端最多等逾時秒數）。 / Read the anemometer once (the backend waits up to the timeout). */
export async function probeAnemometer(request: AnemometerProbeRequest): Promise<AnemometerProbeResult> {
  return readState<AnemometerProbeResult>(await fetch('/api/wind/probe', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  }))
}

export type ScheduleGroup = 'spinner' | 'ball' | 'wash'

/** 每日排程（M13）；時間為主機本地時間 "HH:MM"，日期為 "MM-DD"。 / Daily schedule; host local time, dates as MM-DD. */
export type ScheduleSettings = {
  schemaVersion: 1
  enabled: boolean
  /** 裝置啟動時間：start 含、end 不含；end 早於 start 表示跨午夜。 / Opening hours; an end before the start runs past midnight. */
  hours: { start: string; end: string }
  /** 啟動時間外關閉的燈組。 / Light groups turned off outside the hours. */
  offGroups: ScheduleGroup[]
  /** 每場表演啟動全部馬達，連播完後停止（關閉時間一律停止）。 / Every show starts all motors; they stop after it. */
  startMotors: boolean
  /** 馬達啟動後幾秒才開始演出（0–SHOW_DELAY_MAX_SECONDS）。 / Seconds from the motor start to the show. */
  motorDelaySeconds: number
  /** 表演時段（含頭尾）。 / Show period, both ends included. */
  showHours: { start: string; end: string }
  /** 表演時段內每小時的第幾分開始表演（0、30 = 整點與半點）。 / Minutes of every hour inside the show period. */
  showMinutes: number[]
  /** 另外指定的時間。 / Extra times. */
  showTimes: string[]
  /** 每次表演連播幾輪（1–50）。 / How many times the show plays in a row. */
  showRepeats: number
  /** 平常的演出；null = 不播。 / The usual show; null = none. */
  showId: string | null
  /** 指定日期範圍改播別的演出（由上往下第一個符合的）。 / Other shows for date ranges; the first match wins. */
  dateShows: { from: string; to: string; showId: string }[]
  /** 休館日（1 = 週一 … 7 = 週日，看營業開始那天）：營業時間內不演出、馬達停，只關閉 offGroups；營業時間外照平常關閉。
   *  Closed weekdays (1 = Monday): no shows and motors stop; inside the hours only these groups go dark. */
  closedDays: { weekdays: number[]; offGroups: ScheduleGroup[] }
}

export type ScheduleState = {
  settings: ScheduleSettings
  status: {
    phase: 'disabled' | 'off' | 'closed' | 'standby' | 'show'
    serverTime: string
    inHours: boolean
    todayShowId: string | null
    nextShow: { at: string; showId: string | null } | null
    /** false：後端重啟後還沒確認，排程不會啟動馬達。 / false: not confirmed since the backend started; no motor starts. */
    motorsConfirmed: boolean
    error: string | null
    warning: string | null
  }
}

// 舊版後端沒有排程 API，回 null。 / Older backends lack the schedule API; returns null.
export async function getSchedule(): Promise<ScheduleState | null> {
  const response = await fetch('/api/schedule', { cache: 'no-store' })
  if (response.status === 404) return null
  return readState<ScheduleState>(response)
}

/** 後端重啟後確認一次，排程才會啟動馬達。 / One confirmation per backend start lets the schedule start motors. */
export async function confirmSchedule(): Promise<ScheduleState> {
  return readState<ScheduleState>(await fetch('/api/schedule/confirm', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirmed: true }),
  }))
}

export async function saveSchedule(settings: ScheduleSettings): Promise<ScheduleState> {
  return readState<ScheduleState>(await fetch('/api/schedule', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  }))
}

/** 設備連線狀態（/api/devices）：後端每 10 秒從 source_ip ping 每個 IP。 / Device reachability (backend pings). */
export type BackendDevice = {
  ip: string
  kind: 'spinner' | 'node'
  name: string
  units: number[]
  fixtures: Partial<Record<'ball' | 'wash', number[]>>
  /** null = 還沒檢查或暫停中。 / null = not checked yet or paused. */
  online: boolean | null
  rttMs: number | null
  mac: string | null
  lastSeenAt: number | null
  changedAt: number | null
}

export type BackendDevices = {
  /** disabled：沒設定 source_ip；paused：source_ip 不在本機（離場）；error：無法 ping。 */
  status: 'disabled' | 'starting' | 'checking' | 'paused' | 'error'
  message: string | null
  sourceIp: string | null
  intervalSeconds: number
  checkedAt: number | null
  online: number
  offline: number
  total: number
  devices: BackendDevice[]
}

/** 舊後端沒有這個端點時回傳 null。 / null on backends without the endpoint. */
export async function getBackendDevices(): Promise<BackendDevices | null> {
  const response = await fetch('/api/devices', { cache: 'no-store' })
  if (response.status === 404) return null
  return readState<BackendDevices>(response)
}
