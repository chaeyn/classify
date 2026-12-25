import { useState } from 'react'
import { formatDateTime, formatNumber, useT } from '../i18n'
import { Icon } from '../assistant/icons'
import { useNow } from '../assistant/context'
import { serverDevicesApi, useServerDevices } from '../assistant/useServerDevices'
import {
  clientNames,
  deviceMetrics,
  deviceRows,
  gigabytes,
  isCapacityFresh,
  onlineHostCount,
  type DeviceMetrics,
  type HomeDeviceRow,
} from './model'

type Meter = {
  readonly key: string
  readonly label: string
  readonly value: string
  readonly pct: number
  readonly tooltip: string
}

function metersFor(metrics: DeviceMetrics, reported: string, t: ReturnType<typeof useT>): Meter[] {
  const meters: Meter[] = []
  const suffix = reported ? ` ${t('home.devices.reportedAt', { time: reported })}` : ''
  meters.push({
    key: 'cpu',
    label: t('home.devices.cpu'),
    value: `${metrics.cpu.pct}%`,
    pct: metrics.cpu.pct,
    tooltip:
      t('home.devices.cpuExact', {
        pct: metrics.cpu.pct,
        load: formatNumber(metrics.cpu.load, { maximumFractionDigits: 2 }),
        cores: metrics.cpu.cores,
      }) + suffix,
  })
  meters.push({
    key: 'ram',
    label: t('home.devices.ram'),
    value: `${gigabytes(metrics.ram.usedBytes)}/${gigabytes(metrics.ram.totalBytes)}G`,
    pct: metrics.ram.pct,
    tooltip:
      t('home.devices.ramExact', {
        used: gigabytes(metrics.ram.usedBytes),
        total: gigabytes(metrics.ram.totalBytes),
        pct: metrics.ram.pct,
      }) + suffix,
  })
  if (metrics.gpu) {
    meters.push({
      key: 'gpu',
      label: `${t('home.devices.gpu')} ${metrics.gpu.pct}%`,
      value: `${gigabytes(metrics.gpu.usedBytes)}/${gigabytes(metrics.gpu.totalBytes)}G`,
      pct: metrics.gpu.pct,
      tooltip:
        t('home.devices.gpuExact', {
          pct: metrics.gpu.pct,
          used: gigabytes(metrics.gpu.usedBytes),
          total: gigabytes(metrics.gpu.totalBytes),
        }) + suffix,
    })
  }
  if (metrics.storage) {
    meters.push({
      key: 'storage',
      label: t('home.devices.storage'),
      value: `${metrics.storage.pct}%`,
      pct: metrics.storage.pct,
      tooltip:
        t('home.devices.storageExact', {
          pct: metrics.storage.pct,
          free: gigabytes(metrics.storage.freeBytes),
          total: gigabytes(metrics.storage.totalBytes),
        }) + suffix,
    })
  }
  return meters
}

function parseDate(value: string | null): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function DeviceBody({
  row,
  now,
  onOpen,
}: {
  readonly row: HomeDeviceRow
  readonly now: number
  readonly onOpen: () => void
}) {
  const t = useT()
  const fresh = isCapacityFresh(row.capacity, row.online, now)
  const stale = !row.appOnly && !fresh
  const metrics = row.appOnly ? null : deviceMetrics(row.capacity)
  const reportedDate = parseDate(row.capacity?.reportedAt ?? null)
  const reported =
    reportedDate !== null
      ? formatDateTime(reportedDate, { hour: '2-digit', minute: '2-digit' })
      : ''
  const meters = metrics ? metersFor(metrics, reported, t) : []
  const stateLabel = row.appOnly
    ? t('home.devices.appConnected')
    : row.online
      ? t('home.devices.stateOnline')
      : t('home.devices.stateOffline')
  const label = row.appOnly
    ? `${row.name}, ${stateLabel}`
    : [
        row.name,
        stateLabel,
        ...(stale ? [t('home.devices.stale')] : []),
        ...(stale && reported ? [t('home.devices.reportedAt', { time: reported })] : []),
        ...meters.map((meter) => `${meter.label} ${meter.value}`),
      ].join(', ')

  return (
    <div
      className="home-device-row"
      role="button"
      tabIndex={0}
      aria-label={label}
      data-app-only={row.appOnly || undefined}
      data-stale={stale || undefined}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        onOpen()
      }}
    >
      <div className="home-device-head">
        <Icon name={row.appOnly ? 'smartphone' : 'computer'} size={14} />
        {!row.appOnly && (
          <span
            className="home-device-online"
            data-online={row.online ? 'true' : undefined}
            aria-hidden="true"
          />
        )}
        <span className="home-device-name">{row.name}</span>
        <span className="home-device-state">{stateLabel}</span>
        {row.online && stale && (
          <span className="home-device-stale-tag">{t('home.devices.staleShort')}</span>
        )}
        {stale && reported && (
          <span className="home-device-reported">
            {t('home.devices.reportedAt', { time: reported })}
          </span>
        )}
      </div>
      {row.appOnly ? (
        <p className="home-device-note">{t('home.devices.appOnlyNote')}</p>
      ) : meters.length > 0 ? (
        <div className="home-device-metrics">
          {meters.map((meter) => (
            <button
              key={meter.key}
              type="button"
              className="home-meter"
              title={meter.tooltip}
              aria-label={meter.tooltip}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <span className="home-meter-head">
                <span className="home-meter-label">{meter.label}</span>
                <span className="home-meter-value">{meter.value}</span>
              </span>
              <span className="home-meter-track" aria-hidden="true">
                <span className="home-meter-fill" style={{ width: `${meter.pct}%` }} />
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="home-device-stale">{t('home.devices.stale')}</p>
      )}
    </div>
  )
}

export function DevicesCard({ onOpenDetails }: { readonly onOpenDetails: () => void }) {
  const t = useT()
  const snapshot = useServerDevices()
  const now = useNow(true, 5000)
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)

  if (snapshot.state === 'off') return null

  const rows = deviceRows(snapshot)
  const visible = expanded ? rows : rows.slice(0, 3)
  const more = rows.length - 3
  const hostsOnline = onlineHostCount(rows)
  const clients = clientNames(rows)
  const meta =
    clients.length > 0
      ? t('home.devices.metaOnlineClients', { count: hostsOnline, clients: clients.join(', ') })
      : t('home.devices.metaOnline', { count: hostsOnline })
  const canRefresh = snapshot.state === 'ready'

  const refresh = async () => {
    const api = serverDevicesApi()
    if (!api || busy || !canRefresh) return
    setBusy(true)
    setRefreshError(null)
    try {
      const result = await api.refresh()
      if (!result.ok) setRefreshError(result.error)
    } catch (failed) {
      setRefreshError(failed instanceof Error ? failed.message : String(failed))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="home-card home-card-devices" aria-label={t('home.devices.title')}>
      <header className="home-card-head">
        <h3 className="home-card-title">
          <Icon name="computer" size={14} />
          {t('home.devices.title')}
        </h3>
        <span className="home-card-head-meta">{meta}</span>
        <button
          type="button"
          className="home-icon-button home-device-refresh"
          aria-label={t('home.devices.refresh')}
          title={t('home.devices.refresh')}
          aria-busy={busy || undefined}
          data-busy={busy ? 'true' : undefined}
          disabled={busy || !canRefresh}
          onClick={() => void refresh()}
        >
          <Icon name="refresh" size={14} />
        </button>
        <button type="button" className="home-link-button" onClick={onOpenDetails}>
          {t('home.devices.details')}
        </button>
      </header>

      {refreshError && (
        <p className="home-card-notice" role="status">
          {t('home.devices.refreshFailed', { error: refreshError })}
        </p>
      )}

      {snapshot.state === 'loading' ? (
        <p className="home-empty-text" role="status">
          {t('home.devices.loading')}
        </p>
      ) : snapshot.state === 'failed' ? (
        <p className="home-preparing-body">{t('home.devices.unavailable')}</p>
      ) : rows.length === 0 ? (
        <p className="home-preparing-body">{t('home.devices.unavailable')}</p>
      ) : (
        <>
          <div className="home-device-list">
            {visible.map((row) => (
              <DeviceBody key={row.id} row={row} now={now} onOpen={onOpenDetails} />
            ))}
          </div>
          {more > 0 && (
            <button
              type="button"
              className="home-link-button"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? t('home.devices.less') : t('home.devices.more', { count: more })}
            </button>
          )}
        </>
      )}
      <p className="home-card-note">{t('home.devices.footer')}</p>
    </section>
  )
}
