import { Slider } from './Slider'
import type { SimulationSettings } from '../simulation/model'

export type NumericSetting = Exclude<keyof SimulationSettings, 'ledCount'>

/**
 * 模擬設定（原「物理」分頁）：馬達轉速、控制器影格率與 3D 畫面的曝光、殘影；放在 3D 畫面工具列的下拉框裡。
 * 後端控制時 RPM／FPS 由後端 TOML 決定，不能改。
 * Simulation settings (the former physics tab): motor speed, controller rate and the 3D view's exposure and
 * persistence, in a drop-down of the viewport toolbar. In backend control RPM / FPS come from the backend TOML.
 */
export function SimulationSettingsPanel({ settings, onSetting, backend, unitCount, frameStepLocked }: {
  settings: SimulationSettings
  onSetting: (name: NumericSetting, value: number) => void
  backend: boolean
  unitCount: number
  /** 天氣分類效果啟用時，每台影格錯開由天氣決定。 / A weather category drives the per-unit frame step. */
  frameStepLocked: boolean
}) {
  return (
    <div className="sim-settings-panel">
      <Slider label="Motor speed" value={settings.rpm} min={60} max={600} step={5} unit="RPM"
        onChange={(value) => onSetting('rpm', value)} disabled={backend} />
      <Slider label="Controller rate" value={settings.controllerFps} min={10} max={60} step={1} unit="FPS"
        onChange={(value) => onSetting('controllerFps', value)} disabled={backend} />
      <Slider label="Camera exposure" value={settings.exposureMs} min={0} max={50} step={1} unit="ms"
        onChange={(value) => onSetting('exposureMs', value)} />
      <Slider label="Visual persistence" value={settings.persistenceMs} min={0} max={160} step={5} unit="ms"
        onChange={(value) => onSetting('persistenceMs', value)} />
      <Slider label="Temporal samples" value={settings.temporalSamples} min={8} max={128} step={8} unit="samples"
        onChange={(value) => onSetting('temporalSamples', value)} />
      {unitCount > 1 && (
        <>
          <Slider label="Unit phase step" value={settings.unitPhaseStepDegrees} min={0} max={90} step={5} unit="° / unit"
            onChange={(value) => onSetting('unitPhaseStepDegrees', value)} />
          <Slider label="Effect frame step" value={settings.unitFrameOffsetStep} min={0} max={10} step={1}
            unit="frames / unit" onChange={(value) => onSetting('unitFrameOffsetStep', value)} disabled={frameStepLocked} />
        </>
      )}
      <p className="control-note">
        {backend && 'RPM、FPS 由後端 TOML 控制。'}
        曝光區間內積分連續 rotor angle；LED 顏色只在 controller frame 邊界更新。
        Relative visual preview — not an electrical or safety certification.
      </p>
    </div>
  )
}
