import * as RadioGroup from '@radix-ui/react-radio-group'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import {
  classifyServerReachError,
  classifyServerUrlError,
  pairingLinkError,
  sameReach,
  serverPortError,
  sshHostError,
  type ConnectionApi,
  type ClassifyServerApi,
  type ClassifyServerReach,
  type PairLinkRequest,
} from '../../shared/connection'
import {
  classifyServerSummary,
  reachLabel,
  useClassifyServerView,
  type Summary,
} from './connection'
import { draftOf, REACH_KINDS, reachOf, type ReachDraft } from './reachDraft'
import { ProblemDetail } from './ProblemDetail'
import { Group, Row } from './ui'
import { showToast } from './toasts'
import { useT } from '../i18n'

function StatusLine({ summary, role }: { summary: Summary; role?: 'status' }) {
  return (
    <>
      <p className="status-line" data-tone={summary.tone} role={role}>
        <span className="status-line-dot" aria-hidden="true" />
        {summary.text}
      </p>
      <ProblemDetail summary={summary} />
    </>
  )
}

export function ChangeReach({
  api,
  current,
  onDone,
}: {
  api: ClassifyServerApi
  current: ClassifyServerReach
  onDone: () => void
}) {
  const t = useT()
  const [draft, setDraft] = useState(() => draftOf(current))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const reach = reachOf(draft)
  const reachError = classifyServerReachError(reach)
  const edit = (change: Partial<ReachDraft>) => {
    setDraft({ ...draft, ...change })
    setError(null)
  }
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const moved = await api.move(reach)
      if (moved.ok) onDone()
      else setError(moved.error)
    } finally {
      setBusy(false)
    }
  }
  const actions = (
    <>
      <button
        type="button"
        className="text-button"
        disabled={busy || reachError !== null || sameReach(reach, current)}
        onClick={() => void save()}
      >
        {busy ? t('system.connection.checking') : t('common.save')}
      </button>
      <button type="button" className="text-button" disabled={busy} onClick={onDone}>
        {t('common.cancel')}
      </button>
    </>
  )
  return (
    <>
      <Row
        label={t('system.connection.reachServer')}
        description={t('system.connection.reachServerDescription')}
      >
        <RadioGroup.Root
          className="segmented"
          aria-label={t('system.connection.reachAria')}
          orientation="horizontal"
          value={draft.kind}
          onValueChange={(value) => {
            if (value === 'address' || value === 'ssh') edit({ kind: value })
          }}
        >
          {REACH_KINDS.map((kind) => (
            <RadioGroup.Item key={kind.id} value={kind.id} className="segment" disabled={busy}>
              {kind.label}
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
      </Row>
      {draft.kind === 'address' ? (
        <Row
          label={t('system.connection.newAddress')}
          description={t('system.connection.newAddressDescription')}
        >
          <div className="inline-controls">
            <input
              className="text-input"
              aria-label={t('system.connection.newAddress')}
              spellCheck={false}
              autoComplete="off"
              placeholder="wss://classify.example.com"
              value={draft.url}
              aria-invalid={draft.url.trim() !== '' && reachError !== null}
              onChange={(event) => edit({ url: event.target.value })}
            />
            {actions}
          </div>
        </Row>
      ) : (
        <>
          <Row
            label={t('system.connection.sshHost')}
            description={t('system.connection.sshHostDescription')}
          >
            <input
              className="text-input"
              aria-label={t('system.connection.sshHost')}
              spellCheck={false}
              autoComplete="off"
              placeholder="my-server"
              value={draft.host}
              aria-invalid={draft.host.trim() !== '' && sshHostError(draft.host.trim()) !== null}
              onChange={(event) => edit({ host: event.target.value })}
            />
          </Row>
          <Row
            label={t('system.connection.serverPort')}
            description={t('system.connection.serverPortDescription')}
          >
            <div className="inline-controls">
              <input
                className="text-input connection-port-input"
                aria-label={t('system.connection.serverPort')}
                inputMode="numeric"
                spellCheck={false}
                autoComplete="off"
                value={draft.port}
                aria-invalid={serverPortError(Number(draft.port.trim())) !== null}
                onChange={(event) => edit({ port: event.target.value })}
              />
              {actions}
            </div>
          </Row>
        </>
      )}
      {error && <StatusLine summary={{ tone: 'error', text: error }} role="status" />}
    </>
  )
}

function ClassifyServer({ api, pairLink }: { api: ClassifyServerApi; pairLink?: PairLinkRequest }) {
  const t = useT()
  const view = useClassifyServerView(api)
  const [url, setUrl] = useState('')
  const [code, setCode] = useState('')
  const [link, setLink] = useState(pairLink?.link ?? '')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Summary | null>(null)
  const [moving, setMoving] = useState<boolean | null>(null)
  const linkErrorId = useId()
  const startedPairLink = useRef<number | null>(null)

  const pair = async () => {
    setBusy(true)
    setResult({ tone: 'pending', text: t('system.connection.pairing') })
    try {
      const paired = await api.pair({ url, code })
      if (paired.ok) {
        setCode('')
        setResult(null)
      } else {
        setResult({ tone: 'error', text: paired.error })
      }
    } finally {
      setBusy(false)
    }
  }

  const pairWithLink = useCallback(
    async (raw: string) => {
      if (!api.pairLink) {
        setResult({ tone: 'error', text: t('system.connection.needsDesktop') })
        return
      }
      const invalid = pairingLinkError(raw)
      if (invalid !== null) {
        setResult({ tone: 'error', text: invalid })
        return
      }
      setBusy(true)
      setResult({ tone: 'pending', text: t('system.connection.pairing') })
      try {
        const paired = await api.pairLink(raw.trim())
        if (paired.ok) {
          setLink('')
          setResult(null)
        } else {
          setResult({ tone: 'error', text: paired.error })
        }
      } finally {
        setBusy(false)
      }
    },
    [api, t],
  )

  useEffect(() => {
    if (!pairLink || !view || startedPairLink.current === pairLink.id) return
    startedPairLink.current = pairLink.id
    void Promise.resolve().then(() => {
      setLink(pairLink.link)
      if (view.reach !== null) {
        showToast(t('system.connection.alreadyPaired'), undefined, { tone: 'error' })
        return
      }
      void pairWithLink(pairLink.link)
    })
  }, [pairLink, pairWithLink, t, view])

  if (!view) return <p className="settings-value">{t('common.loading')}</p>

  const urlError = classifyServerUrlError(url.trim())
  const linkError = link.trim() === '' ? null : pairingLinkError(link)

  if (view.reach === null) {
    return (
      <Group title={t('system.connection.serverTitle')}>
        <Row
          label={t('system.connection.serverAddress')}
          description={t('system.connection.serverAddressDescription')}
        >
          <input
            className="text-input"
            aria-label={t('system.connection.serverAddressAria')}
            spellCheck={false}
            autoComplete="off"
            placeholder="wss://classify.example.com"
            value={url}
            aria-invalid={url.trim() !== '' && urlError !== null}
            onChange={(event) => setUrl(event.target.value)}
          />
        </Row>
        <Row
          label={t('system.connection.pairingCode')}
          description={t('system.connection.pairingCodeDescription')}
        >
          <div className="inline-controls">
            <input
              className="text-input"
              aria-label={t('system.connection.pairingCode')}
              spellCheck={false}
              autoComplete="off"
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
            <button
              type="button"
              className="text-button"
              disabled={busy || urlError !== null || code.trim() === ''}
              onClick={() => void pair()}
            >
              {busy ? t('system.connection.pairing') : t('system.connection.pair')}
            </button>
          </div>
        </Row>
        <Row
          label={t('system.connection.pairingLink')}
          description={t('system.connection.pairingLinkDescription')}
        >
          <div className="inline-controls">
            <input
              className="text-input"
              aria-label={t('system.connection.pairingLink')}
              spellCheck={false}
              autoComplete="off"
              placeholder={t('system.connection.pairingLinkPlaceholder')}
              value={link}
              aria-invalid={linkError !== null}
              aria-describedby={linkError ? linkErrorId : undefined}
              onChange={(event) => setLink(event.target.value)}
            />
            <button
              type="button"
              className="text-button"
              disabled={busy || link.trim() === '' || linkError !== null}
              onClick={() => void pairWithLink(link)}
            >
              {busy ? t('system.connection.pairing') : t('system.connection.pairLink')}
            </button>
          </div>
        </Row>
        {linkError && (
          <p id={linkErrorId} className="settings-card-note" data-tone="danger" role="alert">
            {linkError}
          </p>
        )}
        {result && <StatusLine summary={result} role="status" />}
      </Group>
    )
  }

  if (moving ?? view.status.kind === 'moved') {
    return (
      <Group title={t('system.connection.serverTitle')}>
        <ChangeReach api={api} current={view.reach} onDone={() => setMoving(false)} />
      </Group>
    )
  }

  return (
    <Group title={t('system.connection.serverTitle')}>
      <Row
        label={t('system.connection.server')}
        description={t('system.connection.serverDescription')}
      >
        <div className="inline-controls">
          <span className="settings-value" title={reachLabel(view.reach)}>
            {reachLabel(view.reach)}
          </span>
          <button type="button" className="text-button" onClick={() => setMoving(true)}>
            {t('system.connection.changeAddress')}
          </button>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setResult(null)
              void api.remove()
            }}
          >
            {t('common.remove')}
          </button>
        </div>
      </Row>
      <Row label={t('system.connection.live')} description={t('system.connection.liveDescription')}>
        <StatusLine summary={classifyServerSummary(view.status)} />
      </Row>
    </Group>
  )
}

export function ConnectionSettings({
  api,
  pairLink,
}: {
  api: ConnectionApi | null
  pairLink?: PairLinkRequest | undefined
}) {
  const t = useT()
  if (!api) {
    return (
      <Group title={t('system.connection.serverTitle')}>
        <Row
          label={t('system.connection.connection')}
          description={t('system.connection.needsDesktop')}
        >
          <span className="settings-value">{t('system.connection.browserPreview')}</span>
        </Row>
      </Group>
    )
  }
  return <ClassifyServer api={api.classifyServer} pairLink={pairLink} />
}
