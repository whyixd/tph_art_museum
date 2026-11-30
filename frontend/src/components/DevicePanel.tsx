import { useEffect, useState } from 'react'
import { getBackendDevices, type BackendDevice, type BackendDevices } from '../backendApi'

const POLL_MS = 5_000
const GROUP_LABELS = { ball: '球燈', wash: '洗牆燈' } as const

/**
 * 每 5 秒讀一次後端的設備連線狀態；undefined = 讀取中，null = 後端沒有這個功能。
 * Reads the backend's device reachability every 5 s; undefined = loading, null = not supported by the backend.
 */
export function useBackendDevices(enabled: boolean): { devices: BackendDevices | null | undefined, error: string | null } {
  const [devices, setDevices] = useState<BackendDevices | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!enabled) {
      setDevices(undefined)
      return
    }
    let active = true
    const refresh = () => {
      getBackendDevices().then((state) => {
        if (!active) return
        setDevices(state)
        setError(null)
      }, (failure) => { if (active) setError(failure instanceof Error ? failure.message : '無法讀取設備狀態') })
    }
    refresh()
    const timer = window.setInterval(refresh, POLL_MS)
    return () => { active = false; window.clearInterval(timer) }
  }, [enabled])
  return { devices, error }
}

/** 1、2、3、5 → 「1–3、5」。 / Collapse consecutive ids into ranges. */
function ranges(ids: number[]): string {
  const sorted = [...ids].sort((a, b) => a - b)
  const parts: string[] = []
  for (let index = 0; index < sorted.length;) {
    let end = index
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end += 1
    parts.push(end > index ? `${sorted[index]}–${sorted[end]}` : `${sorted[index]}`)
    index = end + 1
  }
  return parts.join('、')
}

function ago(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} 秒`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分鐘`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小時`
  return `${Math.floor(seconds / 86400)} 天`
}

function clock(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function deviceLabel(device: BackendDevice): string {
  if (device.kind === 'spinner') return `轉燈 ${device.units.join('、')}`
  const drives = (Object.entries(device.fixtures) as [keyof typeof GROUP_LABELS, number[]][])
    .map(([group, ids]) => `${GROUP_LABELS[group]} ${ranges(ids)}`).join('；')
  return drives ? `${device.name}（${drives}）` : device.name
}

function stateClass(device: BackendDevice): string {
  return device.online === true ? 'online' : device.online === false ? 'offline' : 'unknown'
}

function stateText(device: BackendDevice): string {
  return device.online === true ? (device.rttMs !== null ? `${device.rttMs} ms` : '在線')
    : device.online === false ? '離線' : '未知'
}

/** 狀態摘要，給狀態列與本頁共用。 / The summary line, shared with the status bar. */
export function devicesSummary(devices: BackendDevices): string {
  switch (devices.status) {
    case 'checking': return devices.offline > 0 ? `設備離線 ${devices.offline}` : `設備 ${devices.online}/${devices.total}`
    case 'paused': return '設備：離場暫停'
    case 'error': return '設備：無法檢查'
    case 'starting': return '設備：檢查中'
    default: return '設備：未啟用'
  }
}

/**
 * 「現場 › 設備」：每台轉燈、每個 DMX 控箱是否回應 ping、延遲、MAC 與最後回應時間。
 * Live › devices: whether each spinner and DMX node answers ping, with round trip, MAC and when it last answered.
 */
export function DevicePanel({ devices, error }: { devices: BackendDevices | null | undefined, error: string | null }) {
  const [selected, setSelected] = useState<string | null>(null)
  if (devices === undefined) return error ? <p className="backend-error" role="alert">{error}</p> : <p className="control-note">讀取中…</p>
  if (devices === null) return <p className="control-note">設備連線狀態需要較新的後端（/api/devices）。</p>

  const now = Date.now() / 1000
  const spinners = devices.devices.filter((device) => device.kind === 'spinner')
  const nodes = devices.devices.filter((device) => device.kind === 'node')
  const chosen = devices.devices.find((device) => device.ip === selected) ?? null
  const count = (list: BackendDevice[]) => `${list.filter((device) => device.online === true).length}/${list.length} 在線`
  const status = devices.status === 'checking'
    ? `在線 ${devices.online}/${devices.total}${devices.offline > 0 ? `，離線 ${devices.offline}` : ''}`
      + (devices.checkedAt !== null ? ` · ${ago(now - devices.checkedAt)}前檢查` : '')
    : devices.status === 'paused'
      ? `離場：${devices.sourceIp}（[artnet] source_ip）不在這台主機，暫停檢查，不送 ping。`
      : devices.status === 'error' ? `無法檢查：${devices.message ?? '未知錯誤'}`
        : devices.status === 'starting' ? '第一次檢查中…' : '後端沒有設定 [artnet] source_ip，不檢查設備。'

  const tile = (device: BackendDevice) => (
    <button type="button" key={device.ip} className={`device-tile ${stateClass(device)}${selected === device.ip ? ' selected' : ''}`}
      aria-pressed={selected === device.ip} title={`${deviceLabel(device)} · ${device.ip} · ${stateText(device)}`}
      onClick={() => setSelected((current) => current === device.ip ? null : device.ip)}>
      {device.kind === 'spinner' ? device.units.join('、') : device.name.replace(/^box-/, '')}
      <small>{stateText(device)}</small>
    </button>
  )

  return (
    <div className="device-panel">
      <p role="status" className={devices.offline > 0 ? 'device-status warn' : 'device-status'}>{status}</p>
      {error && <p className="backend-error" role="alert">{error}</p>}

      <span className="control-label">轉燈 · {count(spinners)}</span>
      <div className="device-tiles" role="group" aria-label="轉燈連線狀態">{spinners.map(tile)}</div>

      {nodes.length > 0 && (
        <>
          <span className="control-label">DMX 控箱（球燈、洗牆燈）· {count(nodes)}</span>
          <div className="device-tiles" role="group" aria-label="DMX 控箱連線狀態">{nodes.map(tile)}</div>
        </>
      )}

      {chosen ? (
        <dl className="device-detail">
          <dt>設備</dt><dd>{deviceLabel(chosen)}</dd>
          <dt>IP</dt><dd>{chosen.ip}</dd>
          <dt>狀態</dt><dd className={stateClass(chosen)}>{stateText(chosen)}
            {chosen.changedAt !== null && chosen.online !== null && `（已 ${ago(now - chosen.changedAt)}）`}</dd>
          <dt>MAC</dt><dd>{chosen.mac ?? '—'}</dd>
          <dt>最後回應</dt><dd>{chosen.lastSeenAt !== null ? `${clock(chosen.lastSeenAt)}（${ago(now - chosen.lastSeenAt)}前）` : '後端啟動後沒有回應過'}</dd>
        </dl>
      ) : <p className="device-hint">點一台看 IP、MAC 與最後回應時間。</p>}

      <p className="control-note">
        後端每 {devices.intervalSeconds} 秒從 {devices.sourceIp ?? 'source_ip'} 對每個 IP 送一次 ping；連續 3 次沒回應才算離線（後端啟動後沒回應過的，第一次就算離線）。
        在線只代表網路通，燈條、馬達是否正常要另外確認。離場（source_ip 不在本機）時暫停，不送任何封包。狀態改變會寫進服務的 log。
      </p>
    </div>
  )
}
