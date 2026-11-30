import { useEffect, useState } from 'react'
import {
  EFFECT_MANIFEST,
  getEffectManifest,
  getVariableParameters,
  presetForUnit,
  rgbToHex,
  type AxisChange,
  type EffectColor,
  type EffectId,
  type EffectPreset,
  type GradientAxis,
  type UnitVariation,
  type UnitVariationDistribution,
} from '../effects'
import type { BackendPatch, BackendPlayback, BackendState, BlackoutGroup, WeatherState } from '../backendApi'
import type { FixturePreset } from '../fixtures'
import type { CompiledSequence, PlaybackRule, SequenceDocument, SequenceEnding, SequenceFrame, SequenceStep, TransitionKind } from '../simulation/sequence'
import { ColorInput, GradientEditor, MultiColorFieldsEditor } from './GradientEditor'
import { Slider } from './Slider'
import { PlaybackProgress } from './PlaybackProgress'
import { SavedSequenceView } from './SavedSequenceView'
import { SequenceEditor } from './SequenceEditor'
import { UnitColorTestPanel } from './UnitColorTestPanel'
import { OutputStatsLine } from './OutputStatsLine'
import { AudioPanel } from './AudioPanel'
import { SchedulePanel } from './SchedulePanel'
import { ShowEditor } from './ShowEditor'
import type { ShowEditorState } from '../useShowEditor'
import { FixtureEditor, GROUP_LABELS, type FixtureGroup } from './FixtureEditor'
import { FixtureTestPanel, type FixtureSelection } from './FixtureTestPanel'
import { CATEGORY_LABELS, WeatherPanel } from './WeatherPanel'
import { WindPanel, type WindGroup, type WindPresets } from './WindPanel'
import type { WindSourceControl } from './WindSourcePanel'
import { DevicePanel, devicesSummary, useBackendDevices } from './DevicePanel'
import type { BackendDevices } from '../backendApi'
import type { SimulationSettings } from '../simulation/model'

export type EditGroup = 'spinner' | FixtureGroup

// 兩層分頁：編輯（效果、串接、演出）、環境（天氣、風力）、現場（只在後端控制：總覽、馬達、排程、音訊、測試）。
// Two levels of tabs: edit, environment, and live (backend control only).
type MainTab = 'edit' | 'environment' | 'live'
type SubTabs = {
  edit: 'effect' | 'sequence' | 'show'
  environment: 'weather' | 'wind'
  live: 'overview' | 'devices' | 'motor' | 'schedule' | 'audio' | 'test'
}
type SubTab = SubTabs[MainTab]

const MAIN_TABS: readonly [MainTab, string][] = [['edit', '編輯'], ['environment', '環境'], ['live', '現場']]
const SUB_TABS: { [M in MainTab]: readonly [SubTabs[M], string][] } = {
  edit: [['effect', '效果'], ['sequence', '串接'], ['show', '演出']],
  environment: [['weather', '天氣'], ['wind', '風力']],
  live: [['overview', '總覽'], ['devices', '設備'], ['motor', '馬達'], ['schedule', '排程'], ['audio', '音訊'], ['test', '測試']],
}
const DEFAULT_SUB: SubTabs = { edit: 'effect', environment: 'wind', live: 'overview' }
const TAB_STORAGE_KEY = 'moon-observe.control-tabs'

/** 上次開的分頁（每個瀏覽器自己記）；讀不到就用預設。 / The last tabs, per browser; defaults when unreadable. */
function loadTabs(): { main: MainTab, sub: SubTabs } {
  try {
    const raw = JSON.parse(window.localStorage.getItem(TAB_STORAGE_KEY) ?? 'null') as { main?: unknown, sub?: Record<string, unknown> } | null
    const main = MAIN_TABS.find(([id]) => id === raw?.main)?.[0] ?? 'edit'
    const pick = <M extends MainTab>(group: M): SubTabs[M] =>
      SUB_TABS[group].find(([id]) => id === raw?.sub?.[group])?.[0] ?? DEFAULT_SUB[group]
    return { main, sub: { edit: pick('edit'), environment: pick('environment'), live: pick('live') } }
  } catch {
    return { main: 'edit', sub: DEFAULT_SUB }
  }
}

type ControlPanelProps = {
  /** 「風力」分頁：待機、風流設定。 / The wind tab: standby and the wind-flow presets. */
  standby: boolean
  onStandby: ((standby: boolean) => void) | null
  windPresets: WindPresets
  onWindPreset: <G extends WindGroup>(group: G, preset: WindPresets[G]) => void
  /** 後端控制：風力來源（Open-Meteo／測試風）與校正。 / Backend control: the wind source and its calibration. */
  windSource: WindSourceControl | null
  settings: SimulationSettings
  weather: WeatherState | null
  onWeather: (weather: WeatherState) => void
  effectPreset: EffectPreset
  unitCount: number
  /** Which group the effect / colour tabs edit. */
  editGroup: EditGroup
  onEditGroup: (group: EditGroup) => void
  fixturePresets: Record<FixtureGroup, FixturePreset | null>
  onFixturePreset: (group: FixtureGroup, preset: FixturePreset | null) => void
  fixtureCounts: Record<FixtureGroup, number>
  fixtureSelection: FixtureSelection
  onFixtureSelection: (selection: FixtureSelection) => void
  patch: BackendPatch | null
  controlMode: 'simulation' | 'backend'
  backendState: BackendState | null
  backendBusy: boolean
  backendError: string | null
  backendDirty: boolean
  playback: BackendPlayback | null
  playbackSupported: boolean
  playbackReceivedAt: number
  playbackError: string | null
  playbackStepCount: number | null
  playingStepId: number | null
  savedSequence: SequenceDocument | null
  backendPlayingStepId: number | null
  sequenceEnabled: boolean
  sequenceConnected: boolean
  sequencePlaybackMode: 'sequence' | 'single'
  sequenceBusy: boolean
  sequenceError: string | null
  sequenceDirty: boolean
  onSaveSequence: () => void
  onReloadSequence: () => void
  sequenceSteps: SequenceStep[]
  sequenceEnding: SequenceEnding
  selectedStepId: number
  sequenceSchedule: CompiledSequence
  currentSequenceFrame: SequenceFrame
  onSequenceEnabled: (enabled: boolean) => void
  onSequenceSelect: (id: number) => void
  onSequencePlayFrom: (id: number) => void
  onSequencePreviewTransition: (id: number) => void
  onSequenceAdd: () => void
  onSequenceDuplicate: () => void
  onSequenceRemove: () => void
  onSequenceMove: (direction: -1 | 1) => void
  onSequencePlayback: (playback: PlaybackRule) => void
  onSequenceEnding: (ending: SequenceEnding) => void
  onSequenceTransition: (kind: TransitionKind, seconds: number) => void
  onRefreshBackend: () => void
  onApplyBackend: () => void
  /** units 省略 = 全部轉燈。 / units omitted = every unit. */
  onMotor: (enabled: boolean, units?: number[]) => void
  onMotorStagger: (stagger: boolean) => void
  /** 全部關燈／恢復。 / All lights off / back on. */
  onBlackout: (enabled: boolean, groups?: BlackoutGroup[]) => void
  onMasterLevel: (level: number) => void
  onRestartBackend: (source: 'sequence' | 'single') => void
  onUnitColorTest: () => void
  onEffectChange: (effectId: EffectId) => void
  onEffectParameter: (key: string, value: number) => void
  onEffectColor: (color: EffectColor) => void
  onUnitVariation: (variation: UnitVariation | null) => void
  showEditor: ShowEditorState
  showEnabled: boolean
  onShowEnabled: (enabled: boolean) => void
  currentShowIndex: number | null
  showPreviewSeconds: number | null
  backendShowPlaying: { showId: string; sectionId: number } | null
  onShowPlayFrom: (sectionId: number) => void
}


/**
 * 馬達：全部或每台個別轉動／停止（255 緩啟動、0 緩停）。舊後端沒有 units 時只顯示全部的按鈕。
 * Motors: start / stop every unit or each one (255 soft start, 0 soft stop). Old backends without units: all only.
 */
function MotorControls({ motor, unitCount, busy, onMotor, onMotorStagger }: {
  motor: BackendState['motor']
  unitCount: number
  busy: boolean
  onMotor: (enabled: boolean, units?: number[]) => void
  onMotorStagger: (stagger: boolean) => void
}) {
  const units = motor.units
  const running = units ? units.filter(Boolean).length : null
  const allRunning = units ? running === unitCount : motor.enabled
  const waiting = motor.waiting ?? []
  const held = waiting.filter((seconds) => seconds !== null) as number[]
  // 緩停可以重複按：每按一次再送一次全部緩停，並顯示送了幾次。 / Soft stop may be pressed again; the count is shown.
  const [stops, setStops] = useState(0)
  useEffect(() => { if (motor.enabled) setStops(0) }, [motor.enabled])
  return (
    <div className="motor-controls">
      <span className="control-label">馬達控制 · Art-Net Channel {motor.channel}</span>
      <p role="status">
        {running === null ? (motor.enabled ? '開啟命令：255（緩啟動）' : '關閉命令：0（緩停）')
          : `轉動中 ${running}／${unitCount} 台`}
        {held.length > 0 && `，其中 ${held.length} 台排隊啟動，最慢 ${Math.ceil(Math.max(...held))} 秒後`}
        {stops > 0 && `　已送出全部緩停 ${stops} 次`}
      </p>
      {motor.stagger !== undefined && (
        <div className="color-controls">
          <span className="control-label">啟動方式</span>
          <div className="segmented-control" aria-label="啟動方式">
            <button type="button" className={motor.stagger ? 'active' : 'secondary'} aria-pressed={motor.stagger}
              onClick={() => onMotorStagger(true)} disabled={busy || motor.stagger}>分區啟動（每秒一個控箱）</button>
            <button type="button" className={!motor.stagger ? 'active' : 'secondary'} aria-pressed={!motor.stagger}
              onClick={() => onMotorStagger(false)} disabled={busy || !motor.stagger}>全部一起啟動</button>
          </div>
          {motor.staggerAvailable === false && (
            <p className="control-note">設定檔沒有控箱分組（[[motor.start_groups]]），兩種方式目前都是一起啟動。</p>
          )}
        </div>
      )}
      <div className="button-row">
        <button type="button" className="secondary" disabled={busy}
          onClick={() => { setStops((count) => count + 1); onMotor(false) }}>全部緩停</button>
        <button type="button" onClick={() => onMotor(true)} disabled={busy || allRunning}>全部緩啟動</button>
      </div>
      {units && (
        <div className="motor-units" role="group" aria-label="每台轉燈的馬達">
          {units.map((on, index) => {
            const wait = on ? waiting[index] ?? null : null
            return (
              <button type="button" key={index} className={wait !== null ? 'waiting' : on ? 'active' : 'secondary'}
                aria-pressed={on}
                title={wait !== null ? `轉燈 ${index + 1} 排隊中，${Math.ceil(wait)} 秒後啟動：按下取消`
                  : on ? `轉燈 ${index + 1} 轉動中：按下緩停` : `轉燈 ${index + 1} 停止：按下緩啟動`}
                onClick={() => onMotor(!on, [index + 1])} disabled={busy}>
                {index + 1}<small>{wait !== null ? `等 ${Math.ceil(wait)} 秒` : on ? '轉動' : '停止'}</small>
              </button>
            )
          })}
        </div>
      )}
      <p className="control-note">
        點編號切換該台轉動／停止（亮色 = 轉動中）。後端啟動時全部停止。啟動會排隊、時間到自動送出：停止後要等約 12 秒（馬達控制板緩停中不接受啟動）；「分區啟動」時同時啟動多台會依控箱每秒放行一組（避免同時衝擊電源），「全部一起啟動」則等待結束後同時送出。停止不排隊，「全部緩停」可以重複按。啟動方式在後端重新啟動後回到分區。Channel {motor.channel} 位於 LED 通道之後；斷線時是否停機需由接收端保障。
      </p>
    </div>
  )
}

const MASTER_PRESETS = [0, 0.4, 0.8, 1] as const

/**
 * 全部燈光亮度：轉燈、球燈、洗牆燈送出前一起乘上；效果、演出、單色測試、閃拍都算，馬達不受影響。
 * Master level: scales every spinner, ball and wash light at output (effects, shows, tests, beat flash); motors untouched.
 */
function MasterLevelControls({ level, onLevel }: { level: number, onLevel: (level: number) => void }) {
  // 拖動時先顯示手上的值，後端回應後跟上。 / Show the dragged value at once; the backend response follows.
  const [dragging, setDragging] = useState<number | null>(null)
  useEffect(() => { setDragging(null) }, [level])
  const shown = Math.round((dragging ?? level) * 100)
  const send = (percent: number) => {
    setDragging(percent / 100)
    onLevel(percent / 100)
  }
  return (
    <div className="color-controls master-level">
      <span className="control-label">全部燈光亮度</span>
      <label className="control-field">
        <span>轉燈、球燈、洗牆燈<output>{shown} %</output></span>
        <input type="range" min={0} max={100} step={1} value={shown} aria-label="全部燈光亮度"
          onChange={(event) => send(Number(event.target.value))} />
      </label>
      <div className="segmented-control" aria-label="亮度預設值">
        {MASTER_PRESETS.map((preset) => (
          <button key={preset} type="button" className={shown === preset * 100 ? 'active' : 'secondary'}
            aria-pressed={shown === preset * 100} onClick={() => send(preset * 100)}>{preset * 100}%</button>
        ))}
      </div>
      <p className="control-note">
        乘在所有輸出上（效果、演出、單色測試、閃拍），馬達不受影響；0% 等於全暗但播放照常前進。後端重新啟動後回到 100%。
      </p>
    </div>
  )
}

const BLACKOUT_GROUPS: readonly [BlackoutGroup, string][] = [['spinner', '轉燈'], ['ball', '球燈'], ['wash', '洗牆燈']]

/**
 * 關燈：勾選要控制的群組（轉燈、球燈、洗牆燈），〔關閉〕〔恢復〕只作用在勾選的群組。關燈的群組送全黑，蓋過效果、
 * 演出與測試；播放在背景照常前進，馬達不受影響。
 * Blackout: tick the groups to control (spinners, balls, washes); the off / on buttons act on the ticked groups only.
 * Groups that are off send black over effects, shows and tests; playback keeps going and motors are untouched.
 */
function BlackoutControls({ blackout, groups, busy, onBlackout }: {
  blackout: boolean
  /** 各群組是否關燈；舊後端沒有（只能全部一起）。 / Per-group state; missing on old backends. */
  groups: Record<BlackoutGroup, boolean> | undefined
  busy: boolean
  onBlackout: (enabled: boolean, groups?: BlackoutGroup[]) => void
}) {
  // 勾選的群組只是這個頁面的選擇，預設三種都勾。 / The ticks are this page's selection; all three by default.
  const [picked, setPicked] = useState<Record<BlackoutGroup, boolean>>({ spinner: true, ball: true, wash: true })
  const chosen = BLACKOUT_GROUPS.filter(([group]) => picked[group]).map(([group]) => group)
  const off = groups ? BLACKOUT_GROUPS.filter(([group]) => groups[group]).map(([, label]) => label) : []
  const any = blackout || off.length > 0
  if (!groups) {
    return (
      <div className={blackout ? 'blackout-controls on' : 'blackout-controls'}>
        <span className="control-label">關閉燈光</span>
        <p role="status">{blackout ? '已關閉：轉燈、球燈、洗牆燈全暗' : '照常播放'}</p>
        <div className="button-row">
          {blackout
            ? <button type="button" onClick={() => onBlackout(false)} disabled={busy}>恢復燈光</button>
            : <button type="button" className="danger" onClick={() => onBlackout(true)} disabled={busy}>關閉全部燈光</button>}
        </div>
      </div>
    )
  }
  // 勾選的群組裡還有亮著的才能關、還有關著的才能恢復。 / Off needs a ticked group still on; on needs one that is off.
  const canOff = chosen.some((group) => !groups[group])
  const canOn = chosen.some((group) => groups[group])
  return (
    <div className={any ? 'blackout-controls on' : 'blackout-controls'}>
      <span className="control-label">關閉燈光</span>
      <p role="status">{blackout ? '已關閉：轉燈、球燈、洗牆燈全暗' : off.length > 0 ? `已關閉：${off.join('、')}` : '照常播放'}</p>
      <div className="blackout-groups" role="group" aria-label="要控制的燈組">
        {BLACKOUT_GROUPS.map(([group, label]) => (
          <label className="scene-toggle" key={group}>
            <input type="checkbox" checked={picked[group]}
              onChange={(event) => setPicked((current) => ({ ...current, [group]: event.target.checked }))} />
            <span>{label}<small>（{groups[group] ? '已關' : '亮'}）</small></span>
          </label>
        ))}
      </div>
      <div className="button-row">
        <button type="button" className="danger" onClick={() => onBlackout(true, chosen)}
          disabled={busy || !canOff}>關閉勾選的燈光</button>
        <button type="button" onClick={() => onBlackout(false, chosen)} disabled={busy || !canOn}>恢復勾選的燈光</button>
      </div>
      <p className="control-note">
        先勾選要控制的燈組，再按〔關閉〕或〔恢復〕；沒勾選的燈組不受影響。關燈期間演出、串接、效果在背景照常前進，恢復後接著播放；蓋過單色測試與閃拍。馬達不受影響（要停請到「現場 › 馬達」）。後端重新啟動後會恢復亮燈。
      </p>
    </div>
  )
}

/**
 * 後端控制時固定在分頁上方：連線狀態、全部燈光亮度與〔全部關燈〕，在任何分頁都能一鍵關燈。
 * 點狀態文字開「現場 › 總覽」（細部的分組關燈、亮度調整在那裡）。
 * Pinned above the tabs in backend control: connection, master level and an all-off button reachable from any tab.
 * The status opens live › overview, where the per-group blackout and the level slider live.
 */
function LiveStatusBar({ state, busy, devices, onBlackout, onOpen, onDevices }: {
  state: BackendState | null
  busy: boolean
  /** 設備連線摘要；舊後端沒有就不顯示。 / Device summary; hidden on old backends. */
  devices: BackendDevices | null | undefined
  onBlackout: (enabled: boolean, groups?: BlackoutGroup[]) => void
  onOpen: () => void
  onDevices: () => void
}) {
  const off = state === null ? [] : state.blackout ? ['全部']
    : BLACKOUT_GROUPS.filter(([group]) => state.blackoutGroups?.[group]).map(([, label]) => label)
  const status = state === null ? '尚未連線' : off.length > 0 ? `關燈中：${off.join('、')}` : '已連線'
  return (
    <div className={`live-status${state === null ? ' offline' : off.length > 0 ? ' dark' : ''}`}>
      <button type="button" className="live-status-open" onClick={onOpen} title="開啟「現場 › 總覽」">
        <span className="live-status-dot" aria-hidden="true" />
        <span role="status">{status}</span>
        {state?.masterLevel !== undefined && <small>亮度 {Math.round(state.masterLevel * 100)}%</small>}
      </button>
      {state !== null && devices && (
        <button type="button" className={`live-status-devices${devices.status === 'checking' && devices.offline > 0 ? ' warn' : ''}`}
          onClick={onDevices} title="開啟「現場 › 設備」">{devicesSummary(devices)}</button>
      )}
      {state !== null && state.blackout !== undefined && (off.length > 0
        ? <button type="button" onClick={() => onBlackout(false)} disabled={busy}>恢復全部燈光</button>
        : <button type="button" className="danger" onClick={() => onBlackout(true)} disabled={busy}>全部關燈</button>)}
    </div>
  )
}

const DISTRIBUTIONS: ReadonlyArray<[UnitVariationDistribution, string]> = [
  ['linear', '依序'],
  ['skip', '跳著排'],
  ['random', '隨機'],
]
function UnitVariationEditor({
  effectPreset,
  unitCount,
  onChange,
}: {
  effectPreset: EffectPreset
  unitCount: number
  onChange: (variation: UnitVariation | null) => void
}) {
  const parameters = getVariableParameters(effectPreset.effectId)
  if (parameters.length === 0) return null
  const variation = effectPreset.unitVariation
  const definition = parameters.find((parameter) => parameter.key === variation?.parameter) ?? parameters[0]

  // 從目前值開始，結束值取往較寬一側的一半，讓差異一開始就看得到。
  // Start at the current value and end halfway toward the wider side, so the difference shows right away.
  const startFor = (key: string): UnitVariation => {
    const parameter = parameters.find((entry) => entry.key === key) ?? parameters[0]
    const current = effectPreset.parameters[parameter.key] ?? parameter.defaultValue
    const edge = current - parameter.min < parameter.max - current ? parameter.max : parameter.min
    const to = parameter.min + Math.round(((current + edge) / 2 - parameter.min) / parameter.step) * parameter.step
    return { parameter: parameter.key, from: current, to: Number(to.toFixed(6)), distribution: variation?.distribution ?? 'linear' }
  }
  const values = variation
    ? Array.from({ length: unitCount }, (_, index) => (
      presetForUnit(effectPreset, index, unitCount).parameters[definition.key]
    ))
    : []

  return (
    <div className="color-controls unit-variation">
      <div className="unit-variation-row">
        <label className="scene-toggle">
          <input type="checkbox" checked={variation !== undefined}
            onChange={(event) => onChange(event.target.checked ? startFor(definition.key) : null)} />
          <span>各燈台不同數值</span>
        </label>
        {variation && (
          <select aria-label="參數" value={definition.key} onChange={(event) => onChange(startFor(event.target.value))}>
            {parameters.map((parameter) => (
              <option key={parameter.key} value={parameter.key}>{parameter.label}</option>
            ))}
          </select>
        )}
      </div>
      {variation && (
        <>
          <div className="segmented-control" aria-label="分布方式">
            {DISTRIBUTIONS.map(([distribution, label]) => (
              <button key={distribution} type="button"
                className={variation.distribution === distribution ? 'active' : 'secondary'}
                aria-pressed={variation.distribution === distribution}
                onClick={() => onChange({ ...variation, distribution })}>{label}</button>
            ))}
          </div>
          <Slider label="起始值" value={variation.from} min={definition.min} max={definition.max}
            step={definition.step} unit={definition.unit}
            onChange={(from) => onChange({ ...variation, from })} />
          <Slider label="結束值" value={variation.to} min={definition.min} max={definition.max}
            step={definition.step} unit={definition.unit}
            onChange={(to) => onChange({ ...variation, to })} />
          <p className="control-note">第 1–{unitCount} 台：{values.map((value) => value.toLocaleString()).join('、')}</p>
        </>
      )}
    </div>
  )
}

// 這些效果的顏色不看漸層方向（隨機填滿每台一色、雙色拖尾依亮點經過取色、往返光環每環一色）。
// These effects ignore the gradient axis (random-fill: one colour per unit; two-tone-trail: by the passing dot;
// moving-rings: one colour per ring).
const IGNORES_AXIS: readonly EffectId[] = ['random-fill', 'two-tone-trail', 'moving-rings', 'color-alternate', 'wave-split']

const AXIS_LABELS: ReadonlyArray<[GradientAxis, string]> = [
  ['radius', '頂部 → 底部'],
  ['strip', '底部一側 → 頂部 → 另一側'],
  ['unit', '依燈台（每台一個純色）'],
]

// 中途切換方向：從效果（串接時為該段）開始計時，九台同時切換。
// Axis change partway through: timed from the effect (or sequence step) start; all units switch together.
function AxisChangeEditor({
  axis,
  change,
  onChange,
}: {
  axis: GradientAxis
  change: AxisChange | undefined
  onChange: (change: AxisChange | undefined) => void
}) {
  const start = (): AxisChange => ({
    to: axis === 'radius' ? 'unit' : 'radius', atSeconds: 4, blendSeconds: 1, repeat: false,
  })
  return (
    <div className="color-controls axis-change">
      <div className="unit-variation-row">
        <label className="scene-toggle">
          <input type="checkbox" checked={change !== undefined}
            onChange={(event) => onChange(event.target.checked ? start() : undefined)} />
          <span>中途切換方向</span>
        </label>
      </div>
      {change && (
        <>
          <label className="control-field gradient-axis">
            <span>切換成</span>
            <select value={change.to}
              onChange={(event) => onChange({ ...change, to: event.target.value as GradientAxis })}>
              {AXIS_LABELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <div className="segmented-control" aria-label="切換方式">
            <button type="button" className={!change.repeat ? 'active' : 'secondary'} aria-pressed={!change.repeat}
              onClick={() => onChange({ ...change, repeat: false })}>切換一次</button>
            <button type="button" className={change.repeat ? 'active' : 'secondary'} aria-pressed={change.repeat}
              onClick={() => onChange({ ...change, repeat: true })}>來回交替</button>
          </div>
          <Slider label={change.repeat ? '每個方向停留' : '切換時間'} value={change.atSeconds} min={0.5} max={30}
            step={0.5} unit="秒" onChange={(atSeconds) => onChange({ ...change, atSeconds })} />
          <Slider label="過渡時間" value={change.blendSeconds} min={0} max={5} step={0.1} unit="秒"
            onChange={(blendSeconds) => onChange({ ...change, blendSeconds })} />
          <p className="control-note">
            {change.to === axis ? '切換前後是同一個方向，看不出變化。' : change.repeat
              ? `從效果開始算（串接時從該段開始），每 ${change.atSeconds} 秒在兩個方向間來回漸變。`
              : `從效果開始算（串接時從該段開始），第 ${change.atSeconds} 秒起漸變到新方向；段落比這短就不會切換。`}
          </p>
        </>
      )}
    </div>
  )
}

function effectParameterMax(
  effectPreset: EffectPreset,
  ledCount: number,
  key: string,
  manifestMax: number,
): number {
  if (effectPreset.effectId !== 'periodic-leds') return manifestMax

  const litCount = Math.max(1, Math.round(effectPreset.parameters.litCount ?? 12))
  const darkGap = Math.max(0, Math.round(effectPreset.parameters.darkGap ?? 12))
  if (key === 'litCount') {
    return Math.min(manifestMax, Math.floor((ledCount - 1) / (darkGap + 1)) + 1)
  }
  if (key === 'darkGap' && litCount > 1) {
    return Math.min(
      manifestMax,
      Math.max(0, Math.floor((ledCount - 1) / (litCount - 1)) - 1),
    )
  }
  return manifestMax
}

export function ControlPanel({
  settings,
  standby,
  onStandby,
  windPresets,
  onWindPreset,
  windSource,
  weather,
  onWeather,
  effectPreset,
  unitCount,
  editGroup,
  onEditGroup,
  fixturePresets,
  onFixturePreset,
  fixtureCounts,
  fixtureSelection,
  onFixtureSelection,
  patch,
  controlMode,
  backendState,
  backendBusy,
  backendError,
  backendDirty,
  playback,
  playbackSupported,
  playbackReceivedAt,
  playbackError,
  playbackStepCount,
  playingStepId,
  savedSequence,
  backendPlayingStepId,
  sequenceEnabled,
  sequenceConnected,
  sequencePlaybackMode,
  sequenceBusy,
  sequenceError,
  sequenceDirty,
  onSaveSequence,
  onReloadSequence,
  sequenceSteps,
  sequenceEnding,
  selectedStepId,
  sequenceSchedule,
  currentSequenceFrame,
  onSequenceEnabled,
  onSequenceSelect,
  onSequencePlayFrom,
  onSequencePreviewTransition,
  onSequenceAdd,
  onSequenceDuplicate,
  onSequenceRemove,
  onSequenceMove,
  onSequencePlayback,
  onSequenceEnding,
  onSequenceTransition,
  onRefreshBackend,
  onApplyBackend,
  onMotor,
  onMotorStagger,
  onBlackout,
  onMasterLevel,
  onRestartBackend,
  onUnitColorTest,
  onEffectChange,
  onEffectParameter,
  onEffectColor,
  onUnitVariation,
  showEditor,
  showEnabled,
  onShowEnabled,
  currentShowIndex,
  showPreviewSeconds,
  backendShowPlaying,
  onShowPlayFrom,
}: ControlPanelProps) {
  const [tabs, setTabs] = useState(loadTabs)
  useEffect(() => {
    try { window.localStorage.setItem(TAB_STORAGE_KEY, JSON.stringify(tabs)) } catch { /* 存不了就算了 / not stored */ }
  }, [tabs])
  const setMainTab = (main: MainTab) => setTabs((current) => ({ ...current, main }))
  const setSubTab = <M extends MainTab>(group: M, sub: SubTabs[M]) =>
    setTabs((current) => ({ ...current, sub: { ...current.sub, [group]: sub } }))
  const [sectionTab, setSectionTab] = useState<'effect' | 'color'>('effect')
  const activeEffect = getEffectManifest(effectPreset.effectId)
  const colorConfig = effectPreset.color

  const weatherFlag = colorConfig.weatherPalette === false ? { weatherPalette: false as const } : {}

  const changeColorMode = (mode: EffectColor['mode']) => {
    if (mode === colorConfig.mode) return
    // 切換時沿用原本的顏色：純色變成清單的第一色，清單取第一色變純色。
    // Keep the colours across modes: a solid colour becomes the first of the list, a list gives its first colour.
    const colors = colorConfig.mode === 'solid' ? [colorConfig.color, { r: 1, g: 1, b: 1 }] : colorConfig.colors
    if (mode === 'solid') {
      onEffectColor({ mode: 'solid', color: colors[0], ...weatherFlag })
    } else if (mode === 'gradient') {
      onEffectColor({
        mode: 'gradient',
        axis: effectPreset.effectId === 'center-out-sine' ? 'radius' : 'strip',
        colors,
        ...weatherFlag,
      })
    } else {
      onEffectColor({ mode: 'multi', colors, order: 'sequence', per: 'point', stepSeconds: 1, fadeSeconds: 0, ...weatherFlag })
    }
  }

  const usesWeather = colorConfig.weatherPalette !== false

  // 天氣色盤只取顏色：方向存在效果的漸層設定裡；純色效果選方向時改成同色兩段的漸層，沒有天氣時看起來一樣。
  // The palette supplies colors only; the axis lives in the effect's gradient. Picking an axis on a solid effect
  // turns it into a two-stop gradient of the same color, which looks identical without weather.
  const changeAxis = (axis: GradientAxis) => {
    onEffectColor(colorConfig.mode === 'gradient'
      ? { ...colorConfig, axis }
      : colorConfig.mode === 'multi' ? colorConfig
      : { mode: 'gradient', axis, colors: [colorConfig.color, { ...colorConfig.color }], ...weatherFlag })
  }

  const axisSelect = (axis: GradientAxis) => (
    <label className="control-field gradient-axis">
      <span>漸層方向</span>
      <select value={axis} onChange={(event) => changeAxis(event.target.value as GradientAxis)}>
        {AXIS_LABELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  )

  // 隨機填滿、雙色拖尾不論方向都一樣，不提供切換。 / random-fill and two-tone-trail ignore the axis, so no axis change.
  const axisChangeEditor = () => colorConfig.mode === 'gradient' && !IGNORES_AXIS.includes(effectPreset.effectId) && (
    <AxisChangeEditor axis={colorConfig.axis} change={colorConfig.axisChange} onChange={(axisChange) => {
      const { axisChange: _omit, ...color } = colorConfig
      onEffectColor(axisChange ? { ...color, axisChange } : color)
    }} />
  )

  // 自訂顏色編輯；當作天氣的備援時，方向已在上方選，不再重複顯示。
  // Custom color editor; as the weather fallback the axis is chosen above, so it is not repeated.
  const customColors = (showAxis: boolean) => (
    <>
      <div className="segmented-control" aria-label="顏色模式">
        <button type="button" className={colorConfig.mode === 'solid' ? 'active' : 'secondary'}
          aria-pressed={colorConfig.mode === 'solid'} onClick={() => changeColorMode('solid')}>純色</button>
        <button type="button" className={colorConfig.mode === 'gradient' ? 'active' : 'secondary'}
          aria-pressed={colorConfig.mode === 'gradient'} onClick={() => changeColorMode('gradient')}>漸層</button>
        {/* 風流的顏色代表風速，只用漸層。 / wind-flow's colour is the wind speed: gradient only. */}
        {effectPreset.effectId !== 'wind-flow' && (
          <button type="button" className={colorConfig.mode === 'multi' ? 'active' : 'secondary'}
            aria-pressed={colorConfig.mode === 'multi'} onClick={() => changeColorMode('multi')}>多色</button>
        )}
      </div>
      {colorConfig.mode === 'solid' ? (
        <ColorInput
          label="顏色"
          color={colorConfig.color}
          onChange={(color) => onEffectColor({ mode: 'solid', color, ...weatherFlag })}
        />
      ) : colorConfig.mode === 'multi' ? (
        <>
          <div className="segmented-control" aria-label="分配單位">
            <button type="button" className={colorConfig.per === 'point' ? 'active' : 'secondary'}
              aria-pressed={colorConfig.per === 'point'} onClick={() => onEffectColor({ ...colorConfig, per: 'point' })}>每個燈點</button>
            <button type="button" className={colorConfig.per === 'unit' ? 'active' : 'secondary'}
              aria-pressed={colorConfig.per === 'unit'} onClick={() => onEffectColor({ ...colorConfig, per: 'unit' })}>每台一色</button>
          </div>
          <MultiColorFieldsEditor value={colorConfig} onChange={(fields) => onEffectColor({ ...colorConfig, ...fields })} />
          <p className="control-note">
            每個燈點：燈條兩半對稱，同一圈的兩顆 LED 同色，轉起來是一圈一色。這個模式不使用各效果自己的配色（例如海浪分色、移動環的每環一色）。
          </p>
        </>
      ) : (
        <>
          {showAxis && !IGNORES_AXIS.includes(effectPreset.effectId) && axisSelect(colorConfig.axis)}
          {showAxis && axisChangeEditor()}
          <GradientEditor
            colors={colorConfig.colors}
            onChange={(colors) => onEffectColor({ ...colorConfig, colors })}
          />
        </>
      )}
    </>
  )

  const changeWeatherPalette = (enabled: boolean) => {
    const { weatherPalette: _omit, ...color } = colorConfig
    onEffectColor(enabled ? color : { ...color, weatherPalette: false })
  }

  // 模擬模式沒有「現場」；沒有天氣資料時「環境」只剩風力。 / No live tab in simulation; no weather sub-tab without data.
  const mainTabs = MAIN_TABS.filter(([id]) => id !== 'live' || controlMode === 'backend').map(([id, label]) => ({ id, label }))
  const shownMain: MainTab = tabs.main === 'live' && controlMode !== 'backend' ? 'edit' : tabs.main
  const subTabs = (SUB_TABS[shownMain] as readonly [SubTab, string][])
    .filter(([id]) => id !== 'weather' || weather).map(([id, label]) => ({ id, label }))
  const wanted: SubTab = tabs.sub[shownMain]
  const shownSub: SubTab = subTabs.some(({ id }) => id === wanted) ? wanted : subTabs[0].id
  const groupSwitch = (
    <div className="segmented-control group-switch" aria-label="編輯群組">
      {(['spinner', 'ball', 'wash'] as const).map((group) => (
        <button key={group} type="button" className={editGroup === group ? 'active' : 'secondary'}
          aria-pressed={editGroup === group} onClick={() => onEditGroup(group)}>
          {GROUP_LABELS[group]}{group !== 'spinner' && fixtureCounts[group] > 0 ? ` ${fixtureCounts[group]}` : ''}
        </button>
      ))}
    </div>
  )
  const fixtureEditor = (which: 'effect' | 'color') => editGroup !== 'spinner' && (
    <FixtureEditor group={editGroup} tab={which} preset={fixturePresets[editGroup]} count={fixtureCounts[editGroup]}
      weatherEnabled={weather?.enabled ?? false} onChange={(preset) => onFixturePreset(editGroup, preset)} />
  )

  // 轉燈效果與顏色的編輯內容；「效果」「顏色」分頁與「演出」分頁的段落效果共用。
  // Spinner effect and colour editors, shared by the effect / colour tabs and the show tab's section editor.
  const spinnerEffectPanel = () => (
          <>
            <label className="control-field effect-picker">
              <span>{(sequenceEnabled || showEnabled) && controlMode === 'simulation' ? '編輯段落效果' : 'Effect'}</span>
              <select
                value={effectPreset.effectId}
                onChange={(event) => onEffectChange(event.target.value as EffectId)}
              >
                {/* 風流只在「風力」分頁設定。 / wind-flow is set up in the wind tab only. */}
                {EFFECT_MANIFEST.filter((effect) => effect.id !== 'wind-flow').map((effect) => (
                  <option key={effect.id} value={effect.id}>{effect.label}</option>
                ))}
              </select>
            </label>

            {effectPreset.effectId === 'random-leds' && (
              <div className="color-controls">
                <span className="control-label">點亮時間模式</span>
                <div className="segmented-control" aria-label="點亮時間模式">
                  <button type="button" className={effectPreset.parameters.durationMode !== 1 ? 'active' : 'secondary'}
                    aria-pressed={effectPreset.parameters.durationMode !== 1}
                    onClick={() => onEffectParameter('durationMode', 0)}>等長</button>
                  <button type="button" className={effectPreset.parameters.durationMode === 1 ? 'active' : 'secondary'}
                    aria-pressed={effectPreset.parameters.durationMode === 1}
                    onClick={() => onEffectParameter('durationMode', 1)}>離中心越遠越短</button>
                </div>
              </div>
            )}

            {activeEffect.parameters.filter((parameter) => (
              parameter.key !== 'durationMode' &&
              parameter.key !== effectPreset.unitVariation?.parameter &&
              (parameter.key !== 'minHoldFrames' || effectPreset.parameters.durationMode === 1)
            )).map((parameter) => (
              <Slider
                key={parameter.key}
                label={parameter.label}
                value={effectPreset.parameters[parameter.key]}
                min={parameter.min}
                max={parameter.key === 'minHoldFrames'
                  ? Math.max(1, Math.round(effectPreset.parameters.holdFrames ?? 4))
                  : effectParameterMax(effectPreset, settings.ledCount, parameter.key, parameter.max)}
                step={parameter.step}
                unit={parameter.unit}
                onChange={(value) => onEffectParameter(parameter.key, value)}
              />
            ))}

            {effectPreset.effectId === 'random-leds' && effectPreset.parameters.durationMode === 1 && (
              <p className="control-note">
                外側設定為 {effectPreset.parameters.minHoldFrames ?? 1} 個 Art-Net 影格
                （目前約 {((effectPreset.parameters.minHoldFrames ?? 1) * 1000 / settings.controllerFps).toFixed(1)} ms）；
                可設下限為 1 影格（{(1000 / settings.controllerFps).toFixed(1)} ms）。
                中心維持變換間隔，越靠外側越接近設定的最短時間。
              </p>
            )}

            <UnitVariationEditor effectPreset={effectPreset} unitCount={unitCount} onChange={onUnitVariation} />

            <p className="effect-description">{activeEffect.description}</p>
          </>
  )
  const spinnerColorPanel = () => (
          <div className="color-controls">
            {weather?.enabled && (
              <>
                <span className="control-label">顏色來源</span>
                <div className="segmented-control" aria-label="顏色來源">
                  <button type="button" className={usesWeather ? 'active' : 'secondary'}
                    aria-pressed={usesWeather} onClick={() => changeWeatherPalette(true)}>天氣色盤</button>
                  <button type="button" className={!usesWeather ? 'active' : 'secondary'}
                    aria-pressed={!usesWeather} onClick={() => changeWeatherPalette(false)}>自訂顏色</button>
                </div>
              </>
            )}
            {usesWeather && weather?.enabled ? (
              <>
                {axisSelect(colorConfig.mode === 'gradient' ? colorConfig.axis : weather.color?.mode === 'gradient' ? weather.color.axis : 'radius')}
                {axisChangeEditor()}
                <p className="control-note">
                  {weather.category && weather.color?.mode === 'gradient' ? (
                    <>
                      目前：{CATEGORY_LABELS[weather.category]}{weather.temperatureC !== null ? ` ${weather.temperatureC} °C` : ''}
                      <span className="palette-swatches" aria-hidden="true">
                        {weather.color.colors.map((color, index) => (
                          <span key={index} style={{ background: rgbToHex(color) }} />
                        ))}
                      </span>
                    </>
                  ) : '目前沒有天氣資料，暫時使用下方的自訂顏色。'}
                </p>
                <details className="fallback-colors">
                  <summary>沒有天氣資料時使用的顏色</summary>
                  {customColors(false)}
                </details>
              </>
            ) : (
              <>
                {customColors(true)}
                {weather?.enabled && (
                  <p className="control-note">天氣啟用時仍輸出這裡的顏色；天氣的分類效果（多雲錯開、雨天線條）照常。</p>
                )}
              </>
            )}
          </div>
          )
  const effectPartSwitch = (
    <div className="segmented-control effect-part-switch" aria-label="編輯項目">
      <button type="button" className={sectionTab === 'effect' ? 'active' : 'secondary'} aria-pressed={sectionTab === 'effect'}
        onClick={() => setSectionTab('effect')}>效果</button>
      <button type="button" className={sectionTab === 'color' ? 'active' : 'secondary'} aria-pressed={sectionTab === 'color'}
        onClick={() => setSectionTab('color')}>顏色</button>
    </div>
  )

  // 演出分頁裡編輯選取段落的效果（群組＋效果／顏色）。 / Section effects inside the show tab (group + effect / colour).
  const sectionEditor = (
    <div className="show-section-effects">
      {effectPartSwitch}
      {groupSwitch}
      {editGroup !== 'spinner' ? fixtureEditor(sectionTab) : sectionTab === 'effect' ? spinnerEffectPanel() : spinnerColorPanel()}
    </div>
  )

  // 後端控制時，效果／色彩分頁直接套用：轉燈、球燈、洗牆燈一起送出，停止演出／串接並改播這個效果。
  // Backend control: apply from the effect / colour tabs (spinner, ball and wash together), replacing a show or sequence.
  const backendApplyBar = () => {
    const replacing = backendShowPlaying ? '演出' : sequencePlaybackMode === 'sequence' ? '串接' : null
    const status = backendState === null ? '尚未連線後端。'
      : replacing ? `後端正在播放${replacing}；套用會停止${replacing}，改播畫面上的效果。`
        : backendDirty ? '畫面上的效果還沒套用到後端。' : '後端正在播放畫面上的效果。'
    return (
      <div className="backend-apply">
        <button type="button" onClick={onApplyBackend}
          disabled={backendBusy || backendState === null || (!backendDirty && replacing === null)}>
          {backendBusy ? '套用中…' : '套用並覆蓋播放'}
        </button>
        <p role="status">{status}轉燈、球燈、洗牆燈的效果與顏色會一起送出。</p>
        {(backendState?.blackout || Object.values(backendState?.blackoutGroups ?? {}).some(Boolean)) && (
          <p className="backend-error" role="alert">目前有燈光被關閉（{backendState?.blackout ? '全部' : BLACKOUT_GROUPS.filter(([group]) => backendState?.blackoutGroups?.[group]).map(([, label]) => label).join('、')}），套用後這些燈仍全暗；按上方的〔恢復全部燈光〕或到「現場 › 總覽」恢復。</p>
        )}
        {backendError && <p className="backend-error" role="alert">{backendError}</p>}
      </div>
    )
  }

  const connected = controlMode === 'backend' && backendState !== null
  const { devices, error: devicesError } = useBackendDevices(connected)
  const notConnected = <p className="control-note">尚未連線後端；連線後才能使用。</p>

  // 現場 › 總覽：連線、播放進度、關燈、亮度、套用與重新播放。 / Live › overview.
  const liveOverview = (
    <div className="backend-connection">
      <p role="status">
        {backendBusy ? '連線／套用中…' : backendState
          ? `已連線 · ${backendState.output.ip} · Universe ${backendState.output.universe} · 版本 ${backendState.revision}`
          : '尚未連線'}
      </p>
      {backendError && <p className="backend-error" role="alert">{backendError}</p>}
      {backendState && <OutputStatsLine />}
      {playbackSupported && (
        <PlaybackProgress playback={playback} receivedAt={playbackReceivedAt}
          error={playbackError} stepCount={playbackStepCount} />
      )}
      {backendState && backendState.blackout !== undefined && (
        <BlackoutControls blackout={backendState.blackout} groups={backendState.blackoutGroups} busy={backendBusy} onBlackout={onBlackout} />
      )}
      {backendState && backendState.masterLevel !== undefined && (
        <MasterLevelControls level={backendState.masterLevel} onLevel={onMasterLevel} />
      )}
      <div className="button-row">
        <button type="button" className="secondary" onClick={onRefreshBackend} disabled={backendBusy}>重新讀取</button>
        <button type="button" onClick={onApplyBackend}
          disabled={backendBusy || backendState === null || !backendDirty}>套用到後端</button>
      </div>
      <p className="control-note">
        {backendState === null ? '連線後才能套用效果。' : backendDirty
          ? '目前畫面有尚未套用的效果變更。' : '目前效果已套用。'}
        轉燈、球燈、洗牆燈的效果、顏色與參數會一起送出；FPS／RPM 由後端 TOML 控制。
      </p>
      <div className="restart-controls">
        <span className="control-label">重新播放</span>
        <div className="button-row">
          <button type="button" className="secondary" onClick={() => onRestartBackend('sequence')}
            disabled={backendBusy || backendState === null}>從頭播放串接</button>
          <button type="button" className="secondary" onClick={() => onRestartBackend('single')}
            disabled={backendBusy || backendState === null}>從頭播放單一效果</button>
        </div>
        <p className="control-note">
          重播後端已儲存的串接或已套用的效果；畫面上尚未儲存、套用的變更不會送出。
        </p>
      </div>
    </div>
  )

  return (
    <section className="controls" aria-label="控制面板">
      {controlMode === 'backend' && (
        <LiveStatusBar state={backendState} busy={backendBusy} devices={devices} onBlackout={onBlackout}
          onOpen={() => { setMainTab('live'); setSubTab('live', 'overview') }}
          onDevices={() => { setMainTab('live'); setSubTab('live', 'devices') }} />
      )}
      <div className="control-tabs" role="tablist" aria-label="控制分頁">
        {mainTabs.map(({ id, label }) => (
          <button type="button" role="tab" key={id} id={`control-tab-${id}`}
            aria-selected={shownMain === id} aria-controls="control-tabpanel"
            className={shownMain === id ? 'active' : 'secondary'} onClick={() => setMainTab(id)}>{label}</button>
        ))}
      </div>
      {subTabs.length > 1 && (
        <div className="control-subtabs" role="tablist" aria-label={`${mainTabs.find(({ id }) => id === shownMain)?.label}的分頁`}>
          {subTabs.map(({ id, label }) => (
            <button type="button" role="tab" key={id} id={`control-subtab-${id}`}
              aria-selected={shownSub === id} aria-controls="control-tabpanel"
              className={shownSub === id ? 'active' : undefined} onClick={() => setSubTab(shownMain, id)}>{label}</button>
          ))}
        </div>
      )}

      <div className="control-tabpanel" id="control-tabpanel" role="tabpanel" aria-labelledby={`control-subtab-${shownSub}`}>
        {shownSub === 'effect' && (
          <>
            {controlMode === 'backend' && backendApplyBar()}
            {effectPartSwitch}
            {groupSwitch}
            {editGroup !== 'spinner' ? fixtureEditor(sectionTab)
              : sectionTab === 'effect' ? spinnerEffectPanel() : spinnerColorPanel()}
          </>
        )}

        {shownSub === 'sequence' && (controlMode === 'simulation' ? (
          <SequenceEditor
            playingStepId={playingStepId}
            enabled={sequenceEnabled}
            connected={sequenceConnected}
            playbackMode={sequencePlaybackMode}
            busy={sequenceBusy}
            error={sequenceError}
            dirty={sequenceDirty}
            onSave={onSaveSequence}
            onReload={onReloadSequence}
            steps={sequenceSteps}
            ending={sequenceEnding}
            selectedId={selectedStepId}
            schedule={sequenceSchedule}
            currentStepIndex={currentSequenceFrame.stepIndex}
            complete={currentSequenceFrame.complete}
            fps={settings.controllerFps}
            unitCount={unitCount}
            fixtureCounts={fixtureCounts}
            onEnabled={onSequenceEnabled}
            onSelect={onSequenceSelect}
            onPlayFrom={onSequencePlayFrom}
            onPreviewTransition={onSequencePreviewTransition}
            onAdd={onSequenceAdd}
            onDuplicate={onSequenceDuplicate}
            onRemove={onSequenceRemove}
            onMove={onSequenceMove}
            onPlayback={onSequencePlayback}
            onEnding={onSequenceEnding}
            onTransition={onSequenceTransition}
          />
        ) : (
          <SavedSequenceView
            document={savedSequence}
            fps={settings.controllerFps}
            unitCount={unitCount}
            playingStepId={backendPlayingStepId}
            playbackMode={sequencePlaybackMode}
            busy={sequenceBusy}
            error={sequenceError}
            restartDisabled={backendBusy || backendState === null}
            onReload={onReloadSequence}
            onRestart={() => onRestartBackend('sequence')}
          />
        ))}

        {shownSub === 'show' && (
          <ShowEditor editor={showEditor} controlMode={controlMode} enabled={showEnabled} onEnabled={onShowEnabled}
            currentIndex={currentShowIndex} previewSeconds={showPreviewSeconds} backendPlaying={backendShowPlaying} fps={settings.controllerFps}
            onPlayFrom={onShowPlayFrom} sectionEditor={sectionEditor} unitCount={unitCount} />
        )}

        {shownSub === 'weather' && weather && <WeatherPanel weather={weather} onWeather={onWeather} />}
        {shownSub === 'wind' && <WindPanel standby={standby} onStandby={onStandby} backend={controlMode === 'backend'} presets={windPresets} onPreset={onWindPreset} source={windSource} />}

        {shownSub === 'overview' && liveOverview}
        {shownSub === 'devices' && (connected ? <DevicePanel devices={devices} error={devicesError} /> : notConnected)}
        {shownSub === 'motor' && (connected
          ? <MotorControls motor={backendState.motor} unitCount={backendState.output.unitCount}
              busy={backendBusy} onMotor={onMotor} onMotorStagger={onMotorStagger} />
          : notConnected)}
        {shownSub === 'schedule' && (connected ? <SchedulePanel /> : notConnected)}
        {shownSub === 'audio' && (connected ? <AudioPanel /> : notConnected)}
        {shownSub === 'test' && (connected ? (
          <>
            <UnitColorTestPanel unitCount={backendState.output.unitCount} onChange={onUnitColorTest} />
            {(fixtureCounts.ball > 0 || fixtureCounts.wash > 0) && (
              <FixtureTestPanel counts={fixtureCounts} patch={patch} selected={fixtureSelection}
                onSelect={onFixtureSelection} onChange={onUnitColorTest} />
            )}
          </>
        ) : notConnected)}
      </div>
    </section>
  )
}
