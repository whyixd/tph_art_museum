import type { BackendWind, BackendWindCalibration, BackendWindSource } from '../backendApi'
import { Slider } from './Slider'

export type WindSourceControl = {
  wind: BackendWind
  onSource: (source: BackendWindSource) => void
  onCalibration: (calibration: BackendWindCalibration) => void
}

const POINTS = ['北', '北北東', '東北', '東北東', '東', '東南東', '東南', '南南東', '南', '南南西', '西南', '西南西', '西', '西北西', '西北', '北北西']

/** 0° → 「北」、78° → 「東北東」。 / Bearing to a 16-point compass name. */
function compass(bearing: number): string {
  return POINTS[Math.round(((bearing % 360) + 360) % 360 / 22.5) % 16]
}

function ago(epochSeconds: number): string {
  const seconds = Math.max(0, Date.now() / 1000 - epochSeconds)
  if (seconds < 60) return '剛剛'
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分鐘前`
  return `${Math.floor(seconds / 3600)} 小時前`
}

/**
 * 風力來源（後端控制）：Open-Meteo 或測試風，Open-Meteo 目前的風與換算，以及場地方位、風速倍率的校正。
 * The wind source (backend control): Open-Meteo or the test wind, Open-Meteo's current wind and its conversion, and the
 * site bearing and speed factor calibration.
 */
export function WindSourcePanel({ wind, onSource, onCalibration }: WindSourceControl) {
  if (wind.source === undefined || wind.calibration === undefined) {
    return <p className="control-note">這個後端版本只有測試風（Open-Meteo 風力需要 rc.23 以上）。</p>
  }
  const { source, using, calibration } = wind
  const openmeteo = wind.openmeteo ?? null
  const known = openmeteo !== null && openmeteo.speedMs !== null && openmeteo.fromDeg !== null
  const status = source === 'test' ? '使用測試風（下面的滑桿）。'
    : using === 'openmeteo' ? `使用 Open-Meteo：${wind.effective?.speedMs.toFixed(1)} m/s，往場地 ${wind.effective?.flowDeg.toFixed(0)}°。`
      : `Open-Meteo 沒有一小時內的資料${openmeteo?.error ? `（${openmeteo.error}）` : '（還沒抓到）'}，暫用測試風。`
  // +y 是 +x 逆時針 90°（上視圖），方位角 = northDeg − 90。 / +y is +x turned 90° counter-clockwise: bearing − 90.
  const yBearing = (calibration.northDeg + 270) % 360

  return (
    <div className="color-controls wind-source">
      <span className="control-label">風力來源</span>
      <div className="segmented-control" aria-label="風力來源">
        <button type="button" className={source === 'openmeteo' ? 'active' : 'secondary'} aria-pressed={source === 'openmeteo'}
          disabled={openmeteo === null} onClick={() => onSource('openmeteo')}>Open-Meteo</button>
        <button type="button" className={source === 'test' ? 'active' : 'secondary'} aria-pressed={source === 'test'}
          onClick={() => onSource('test')}>測試風</button>
      </div>
      <p role="status" className={source === 'openmeteo' && using !== 'openmeteo' ? 'backend-error' : 'control-note'}>{status}</p>
      {openmeteo === null ? (
        <p className="control-note">
          後端的 config.toml 沒有座標，不抓 Open-Meteo。在 [wind] 加上 latitude、longitude（或已設定 [weather]）後重新啟動服務。
        </p>
      ) : (
        <dl className="wind-source-detail">
          <dt>Open-Meteo</dt>
          <dd>{known
            ? <>{openmeteo.speedMs!.toFixed(1)} m/s（陣風 {openmeteo.gustMs?.toFixed(1) ?? '—'}），從{compass(openmeteo.fromDeg!)}吹來（{openmeteo.fromDeg!.toFixed(0)}°）</>
            : '還沒抓到'}</dd>
          {known && (
            <>
              <dt>換算後</dt>
              <dd>× {calibration.openmeteoScale.toFixed(2)} = {openmeteo.scaledSpeedMs!.toFixed(1)} m/s，往場地 {openmeteo.flowDeg!.toFixed(0)}°</dd>
            </>
          )}
          <dt>資料時間</dt>
          <dd>{openmeteo.observedAt ? openmeteo.observedAt.replace('T', ' ') : '—'}
            {openmeteo.fetchedAt !== null && `（${ago(openmeteo.fetchedAt)}抓取，每 ${openmeteo.intervalMinutes} 分鐘）`}</dd>
          <dt>位置</dt>
          <dd>{openmeteo.latitude.toFixed(4)}, {openmeteo.longitude.toFixed(4)}</dd>
          {openmeteo.error && known && <><dt>上次抓取</dt><dd className="offline">失敗：{openmeteo.error}（沿用上一筆）</dd></>}
        </dl>
      )}
      {openmeteo !== null && (
        <>
          <Slider label="場地 +x（沿長牆）方位角" value={calibration.northDeg} min={0} max={359} step={1}
            unit={`°（${compass(calibration.northDeg)}；+y 朝${compass(yBearing)}）`}
            onChange={(northDeg) => onCalibration({ ...calibration, northDeg })} />
          <Slider label="Open-Meteo 風速倍率" value={calibration.openmeteoScale} min={0.1} max={2} step={0.05} unit="×"
            onChange={(openmeteoScale) => onCalibration({ ...calibration, openmeteoScale })} />
          <p className="control-note">
            方位角：從 x 小的一端往 x 大的一端（+x），以真北為 0° 順時針量（Google 地圖衛星圖量長牆最準；手機指南針請設成真北，或把磁北讀數減約 4–5°）。
            Open-Meteo 是 10 m 高、數公里網格的模型風，每約 15 分鐘更新；現場較低、有建物遮擋，所以先乘上倍率（暫定 0.7）。
            平滑時間、陣風擾動用下面測試風的設定。
          </p>
        </>
      )}
    </div>
  )
}
