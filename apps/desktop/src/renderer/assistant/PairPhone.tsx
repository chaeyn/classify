import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { encode } from 'uqr'
import {
  isPairingAddress,
  PAIRING_NAME_MAX,
  type ServerDevicePairingKind,
  type ServerDevicePairingResult,
  type ServerDevicesApi,
} from '../../shared/server-devices'
import { useT, type T } from '../i18n'
import { useNow } from './context'
import './pair-phone.css'

const DEFAULT_NAME = 'iPhone'

type Pairing = {
  readonly kind: ServerDevicePairingKind
  readonly expiresAt: string
  readonly link: string
}

type PairingApi = Pick<ServerDevicesApi, 'createPairing'>

function pairingError(
  result: Extract<ServerDevicePairingResult, { ok: false }>,
  translate: T,
): string {
  switch (result.reason) {
    case 'not-connected':
      return translate('system.devices.notConnected')
    case 'invalid-name':
      return translate('system.devices.pair.error.invalidName')
    case 'invalid-address':
      return translate('system.devices.pair.error.invalidAddress')
    case 'no-relay':
      return translate('system.devices.pair.error.noRelay')
    case 'failed':
      return translate('system.devices.pair.error.failed', { error: result.error })
  }
}

function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes)}:${String(seconds).padStart(2, '0')}`
}

function PairNotice({ tone, text }: { tone: 'pending' | 'error'; text: string }) {
  return (
    <p
      className="status-line pair-phone-status"
      data-tone={tone}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      <span className="status-line-dot" aria-hidden="true" />
      <span>{text}</span>
    </p>
  )
}

function QrCode({ value }: { value: string }) {
  const t = useT()
  const qr = useMemo(() => encode(value, { ecc: 'M', border: 2 }), [value])
  const path = useMemo(() => {
    let d = ''
    for (let y = 0; y < qr.size; y += 1) {
      for (let x = 0; x < qr.size; x += 1) {
        if (qr.data[y]?.[x]) d += `M${String(x)} ${String(y)}h1v1h-1z`
      }
    }
    return d
  }, [qr])
  return (
    <svg
      className="pair-phone-qr-svg"
      viewBox={`0 0 ${String(qr.size)} ${String(qr.size)}`}
      role="img"
      aria-label={t('system.devices.pair.qrLabel')}
      shapeRendering="crispEdges"
    >
      <rect width={qr.size} height={qr.size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  )
}

export function PairPhone({
  api,
  disabled,
  prefill = '',
}: {
  api: PairingApi
  disabled: boolean
  prefill?: string
}) {
  const t = useT()
  const [name, setName] = useState(DEFAULT_NAME)
  const [address, setAddress] = useState(prefill)
  const [pairing, setPairing] = useState<Pairing | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const auto = useRef(false)
  const lastPrefill = useRef(prefill)
  const ids = { title: useId(), name: useId(), address: useId() }

  useEffect(() => {
    const previous = lastPrefill.current
    if (prefill === previous) return
    lastPrefill.current = prefill
    setAddress((current) => (current === '' || current === previous ? prefill : current))
  }, [prefill])

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current)
    },
    [],
  )

  const trimmedName = name.trim()
  const trimmedAddress = address.trim()
  const nameInvalid = trimmedName === '' || trimmedName.length > PAIRING_NAME_MAX
  const addressInvalid = trimmedAddress !== '' && !isPairingAddress(trimmedAddress)
  const canCreate = !disabled && !busy && !nameInvalid && !addressInvalid

  const generate = useCallback(
    async (pairName: string, pairAddress: string) => {
      setBusy(true)
      setError(null)
      setCopied(false)
      try {
        const result = await api.createPairing(
          pairAddress === '' ? { name: pairName } : { name: pairName, address: pairAddress },
        )
        if (result.ok) {
          setPairing({ kind: result.kind, expiresAt: result.expiresAt, link: result.link })
        } else {
          setPairing(null)
          setError(pairingError(result, t))
        }
      } catch (cause) {
        setPairing(null)
        setError(
          t('system.devices.pair.error.failed', {
            error: cause instanceof Error ? cause.message : String(cause),
          }),
        )
      } finally {
        setBusy(false)
      }
    },
    [api, t],
  )

  useEffect(() => {
    if (disabled || auto.current) return
    auto.current = true
    void generate(name.trim(), prefill.trim())
  }, [disabled, generate, name, prefill])

  const now = useNow(pairing !== null, 1000)
  const expiresAt = pairing === null ? Number.NaN : Date.parse(pairing.expiresAt)
  const remaining = Number.isFinite(expiresAt) ? expiresAt - now : 0
  const expired = pairing !== null && remaining <= 0
  const active = pairing !== null && !expired

  const copy = async (link: string) => {
    try {
      if (window.classify?.clipboard) await window.classify.clipboard.writeText(link)
      else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(link)
      else return
      setCopied(true)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!canCreate) return
    void generate(trimmedName, trimmedAddress)
  }

  return (
    <section className="settings-group pair-phone" aria-labelledby={ids.title}>
      <h4 className="settings-group-title" id={ids.title}>
        {t('system.devices.pair.title')}
      </h4>
      <form className="settings-card" onSubmit={submit}>
        <div className="settings-row">
          <div className="settings-row-text">
            <label className="settings-row-label" htmlFor={ids.name}>
              {t('system.devices.pair.name')}
            </label>
            <span className="settings-row-description">
              {t('system.devices.pair.nameDescription')}
            </span>
          </div>
          <div className="settings-row-control">
            <input
              id={ids.name}
              className="text-input"
              autoComplete="off"
              spellCheck={false}
              maxLength={PAIRING_NAME_MAX}
              value={name}
              aria-invalid={nameInvalid}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <label className="settings-row-label" htmlFor={ids.address}>
              {t('system.devices.pair.address')}
            </label>
            <span className="settings-row-description">
              {t('system.devices.pair.addressDescription')}
            </span>
          </div>
          <div className="settings-row-control">
            <input
              id={ids.address}
              className="text-input"
              autoComplete="off"
              spellCheck={false}
              placeholder="wss://classify.example.com"
              value={address}
              aria-invalid={addressInvalid}
              onChange={(event) => setAddress(event.target.value)}
            />
          </div>
        </div>
        {active ? (
          <>
            <div className="pair-phone-result">
              <div className="pair-phone-qr">
                <QrCode value={pairing.link} />
              </div>
              <div className="pair-phone-details">
                <p className="pair-phone-expiry">
                  {t('system.devices.pair.expiresIn', { time: formatRemaining(remaining) })}
                </p>
                {pairing.kind === 'key' && (
                  <p className="pair-phone-notice">{t('system.devices.pair.keyNotice')}</p>
                )}
                <code className="pair-phone-link">{pairing.link}</code>
                <div className="inline-controls pair-phone-actions">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => void copy(pairing.link)}
                  >
                    {copied ? t('system.devices.pair.copied') : t('system.devices.pair.copyLink')}
                  </button>
                  <button
                    type="submit"
                    className="text-button"
                    data-variant="primary"
                    disabled={!canCreate}
                  >
                    {busy ? t('system.devices.pair.creating') : t('system.devices.pair.newCode')}
                  </button>
                </div>
              </div>
            </div>
            {disabled && (
              <div className="pair-phone-status-row">
                <PairNotice tone="error" text={t('system.devices.pair.offline')} />
              </div>
            )}
          </>
        ) : (
          <div className="pair-phone-result pair-phone-empty">
            {expired && (
              <p className="pair-phone-expiry" data-expired="true" role="status">
                {t('system.devices.pair.expired')}
              </p>
            )}
            {busy && <PairNotice tone="pending" text={t('system.devices.pair.creating')} />}
            {error && <PairNotice tone="error" text={error} />}
            {disabled && <PairNotice tone="error" text={t('system.devices.pair.offline')} />}
            <div className="inline-controls pair-phone-actions">
              <button
                type="submit"
                className="text-button"
                data-variant="primary"
                disabled={!canCreate}
              >
                {busy
                  ? t('system.devices.pair.creating')
                  : expired
                    ? t('system.devices.pair.newCode')
                    : t('system.devices.pair.create')}
              </button>
            </div>
          </div>
        )}
      </form>
    </section>
  )
}
