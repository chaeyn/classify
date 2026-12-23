import * as Dialog from '@radix-ui/react-dialog'
import * as RadioGroup from '@radix-ui/react-radio-group'
import type { Move, MoveFolder, MoveSignIn } from '@chaeyn/classify-protocol'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  CLASSIFY_SERVER_PORT,
  classifyServerReachError,
  type ClassifyServerReach,
} from '../../shared/connection'
import type {
  MainDeviceCheck,
  MainDeviceTally,
  ServerDevice,
  ServerDevicesApi,
} from '../../shared/server-devices'
import { draftOf, reachOf, REACH_KINDS, type ReachDraft } from './reachDraft'
import { usePortalContainer } from './context'
import { Icon } from './icons'
import { reachLabel } from './connection'
import { t, useT, type MessageKey } from '../i18n'

type Step =
  | { kind: 'check' }
  | { kind: 'confirm'; check: MainDeviceCheck }
  | { kind: 'move'; id: string; before: MainDeviceTally | null }
  | { kind: 'reconnect'; id: string; before: MainDeviceTally | null; error: string | null }
  | { kind: 'done'; before: MainDeviceTally | null }

type RowState = 'waiting' | 'running' | 'done' | 'failed'

const PHASE_ROWS: readonly { phase: Move['phase']; label: MessageKey }[] = [
  { phase: 'locked', label: 'system.move.phase.lock' },
  { phase: 'carried', label: 'system.move.phase.carry' },
  { phase: 'handed-over', label: 'system.move.phase.handOver' },
]

const ROW_STATE: Record<RowState, MessageKey> = {
  waiting: 'system.move.state.waiting',
  running: 'system.move.state.running',
  done: 'system.move.state.done',
  failed: 'system.move.state.failed',
}

function defaultDraft(device: ServerDevice): ReachDraft {
  return draftOf({ kind: 'ssh', host: device.sshAlias ?? '', port: CLASSIFY_SERVER_PORT })
}

function ReachFields({
  draft,
  disabled,
  onChange,
}: {
  draft: ReachDraft
  disabled: boolean
  onChange(draft: ReachDraft): void
}) {
  const t = useT()
  const ids = { url: useId(), host: useId(), port: useId() }
  const edit = (change: Partial<ReachDraft>) => onChange({ ...draft, ...change })
  return (
    <>
      <RadioGroup.Root
        className="segmented"
        aria-label={t('system.move.reachAria')}
        orientation="horizontal"
        value={draft.kind}
        onValueChange={(value) => {
          if (value === 'address' || value === 'ssh') edit({ kind: value })
        }}
      >
        {[...REACH_KINDS].reverse().map((kind) => (
          <RadioGroup.Item key={kind.id} value={kind.id} className="segment" disabled={disabled}>
            {kind.label}
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
      {draft.kind === 'ssh' ? (
        <div className="main-move-fields">
          <label className="place-field" htmlFor={ids.host}>
            {t('system.connection.sshHost')}
            <input
              id={ids.host}
              className="text-input"
              spellCheck={false}
              autoComplete="off"
              disabled={disabled}
              value={draft.host}
              onChange={(event) => edit({ host: event.target.value })}
            />
          </label>
          <label className="place-field" htmlFor={ids.port}>
            {t('system.move.port')}
            <input
              id={ids.port}
              className="text-input connection-port-input"
              inputMode="numeric"
              disabled={disabled}
              value={draft.port}
              onChange={(event) => edit({ port: event.target.value })}
            />
          </label>
        </div>
      ) : (
        <label className="place-field" htmlFor={ids.url}>
          {t('system.move.address')}
          <input
            id={ids.url}
            className="text-input"
            spellCheck={false}
            autoComplete="off"
            placeholder="wss://classify.example.com"
            disabled={disabled}
            value={draft.url}
            onChange={(event) => edit({ url: event.target.value })}
          />
        </label>
      )}
    </>
  )
}

function side(entry: MoveSignIn['source']): string {
  if (entry === null) return t('system.move.notInstalled')
  const state =
    entry.signedIn === null
      ? t('system.move.notReported')
      : entry.signedIn
        ? t('system.move.signedIn')
        : t('system.move.signedOut')
  return t('system.move.versionState', { version: entry.version, state })
}

function SignInTable({ rows, target }: { rows: readonly MoveSignIn[]; target: string }) {
  const t = useT()
  if (rows.length === 0) return null
  return (
    <table className="main-move-signins">
      <caption>{t('system.move.signIns')}</caption>
      <thead>
        <tr>
          <th scope="col">{t('system.move.agentCli')}</th>
          <th scope="col">{t('system.move.mainNow')}</th>
          <th scope="col">{target}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.name} data-sign-in-after={row.signInAfter || undefined}>
            <th scope="row">{row.name}</th>
            <td>{side(row.source)}</td>
            <td>
              {side(row.target)}
              {row.signInAfter && (
                <span className="main-move-flag">{t('system.move.signInAfter', { target })}</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function FixCommand({ command }: { command: string }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  return (
    <span className="main-move-fixcmd">
      <code>{command}</code>
      <button
        type="button"
        className="text-button"
        onClick={() =>
          void navigator.clipboard?.writeText(command).then(
            () => setCopied(true),
            () => undefined,
          )
        }
      >
        {copied ? t('common.copied') : t('system.move.copyFix')}
      </button>
    </span>
  )
}

const FOLDER_KIND: Record<MoveFolder['kind'], MessageKey> = {
  vault: 'system.move.folder.vault',
  work: 'system.move.folder.work',
  link: 'system.move.folder.link',
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return (
    <section className="main-move-group" aria-labelledby={id}>
      <h3 className="main-move-group-title" id={id}>
        {title}
      </h3>
      {children}
    </section>
  )
}

function CheckResult({ check, target }: { check: MainDeviceCheck; target: string }) {
  const t = useT()
  const lost = !check.secrets.carry && check.secrets.lost.length > 0
  const folders = check.folders ?? []
  const ssh = check.ssh ?? []
  return (
    <div className="main-move-check">
      {check.blockers.length > 0 && (
        <Group title={t('system.move.blockers')}>
          <ul className="main-move-blockers" role="alert" aria-label={t('system.move.blockers')}>
            {check.blockers.map((blocker) => (
              <li key={`${blocker.on}:${blocker.text}`}>
                {blocker.text}
                {blocker.fix !== undefined && <FixCommand command={blocker.fix} />}
              </li>
            ))}
          </ul>
          <p className="main-move-fix">{t('system.move.blockersFix')}</p>
        </Group>
      )}
      {(check.notes.length > 0 || lost) && (
        <Group title={t('system.move.warnings')}>
          {check.notes.map((note) => (
            <p key={note} className="place-note" role="note">
              {note}
            </p>
          ))}
          {lost && (
            <p className="place-note" role="note">
              {t('system.move.secretsLost', { target, list: check.secrets.lost.join(', ') })}
            </p>
          )}
        </Group>
      )}
      {folders.length > 0 && (
        <Group title={t('system.move.folders')}>
          <p className="main-move-lede">{t('system.move.foldersLede', { target })}</p>
          <ul className="main-move-items">
            {folders.map((folder) => (
              <li key={folder.path}>
                <span className="main-move-item-name">
                  <code className="main-move-path">{folder.path}</code>
                  <span className="main-move-kind">{t(FOLDER_KIND[folder.kind])}</span>
                </span>
                <code className="main-move-fix main-move-command">{folder.fix}</code>
              </li>
            ))}
          </ul>
        </Group>
      )}
      {ssh.length > 0 && (
        <Group title={t('system.move.ssh', { target })}>
          <p className="main-move-lede">{t('system.move.sshLede', { target })}</p>
          <ul className="main-move-items">
            {ssh.map((device) => (
              <li key={device.device} data-reached={device.reached}>
                <span className="main-move-item-name">
                  <span>{device.name}</span>
                  <span className="main-move-state">
                    {device.reached
                      ? t('system.move.sshReached')
                      : t('system.move.sshNotReached', { reason: device.reason ?? '' })}
                  </span>
                </span>
                {device.fix && <span className="main-move-fix">{device.fix}</span>}
              </li>
            ))}
          </ul>
        </Group>
      )}
      <SignInTable rows={check.signIns} target={target} />
    </div>
  )
}

function Confirmation({ check, target }: { check: MainDeviceCheck; target: string }) {
  const lost = check.secrets.carry ? [] : check.secrets.lost
  const signIns = check.signIns.filter((row) => row.signInAfter)
  const folders = check.folders ?? []
  const unreached = (check.ssh ?? []).filter((device) => !device.reached)
  const t = useT()
  return (
    <div className="main-move-confirm">
      <p className="runs-dialog-description">{t('system.move.confirm', { target })}</p>
      {lost.length > 0 && (
        <>
          <p className="runs-dialog-description">{t('system.move.notCarried')}</p>
          <ul className="place-plan" aria-label={t('system.move.notCarriedAria')}>
            {lost.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </>
      )}
      {signIns.length > 0 && (
        <>
          <p className="runs-dialog-description">{t('system.move.signInAfterList', { target })}</p>
          <ul className="place-plan" aria-label={t('system.move.signInOn', { target })}>
            {signIns.map((row) => (
              <li key={row.name}>{row.name}</li>
            ))}
          </ul>
        </>
      )}
      {folders.length > 0 && (
        <>
          <p className="runs-dialog-description">{t('system.move.foldersStay')}</p>
          <ul className="place-plan" aria-label={t('system.move.foldersStayAria')}>
            {folders.map((folder) => (
              <li key={folder.path}>{folder.path}</li>
            ))}
          </ul>
        </>
      )}
      {unreached.length > 0 && (
        <>
          <p className="runs-dialog-description">{t('system.move.sshUnreached', { target })}</p>
          <ul className="place-plan" aria-label={t('system.move.sshUnreachedAria', { target })}>
            {unreached.map((device) => (
              <li key={device.device}>{device.name}</li>
            ))}
          </ul>
        </>
      )}
      {check.notes.length > 0 && (
        <ul className="place-plan" aria-label={t('system.move.notes')}>
          {check.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Rows({ rows }: { rows: readonly { label: string; state: RowState; line: string }[] }) {
  const t = useT()
  return (
    <ol className="place-stages">
      {rows.map((row) => (
        <li key={row.label} className="place-stage" data-state={row.state}>
          <span className="place-stage-mark" aria-hidden="true">
            {row.state === 'done' ? (
              <Icon name="check" size={12} />
            ) : row.state === 'failed' ? (
              '!'
            ) : null}
          </span>
          <span className="place-stage-label">
            {row.label}
            <span className="sr-only">, {t(ROW_STATE[row.state])}</span>
          </span>
          {row.line ? (
            <span className="place-stage-line" role={row.state === 'failed' ? 'alert' : undefined}>
              {row.line}
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  )
}

function progressRows(
  move: Move | null,
  reached: number,
  step: Step,
  reach: ClassifyServerReach,
  target: string,
) {
  const cancelled = move?.phase === 'cancelled'
  const rows = PHASE_ROWS.map((entry, index) => {
    let state: RowState = 'waiting'
    if (index <= reached) state = 'done'
    else if (index === reached + 1) state = cancelled ? 'failed' : 'running'
    const line =
      state === 'failed'
        ? (move?.reason ?? t('system.move.cancelled'))
        : state === 'done' && entry.phase === 'handed-over'
          ? t('system.move.isMain', { target })
          : ''
    return { label: t(entry.label), state, line }
  })
  const reconnect: RowState =
    step.kind === 'done'
      ? 'done'
      : step.kind === 'reconnect'
        ? step.error
          ? 'failed'
          : 'running'
        : 'waiting'
  return [
    ...rows,
    {
      label: t('system.move.reconnect'),
      state: reconnect,
      line:
        step.kind === 'reconnect' && step.error
          ? step.error
          : t('system.move.switches', { reach: reachLabel(reach) }),
    },
  ]
}

function Tally({ before, after }: { before: MainDeviceTally | null; after: MainDeviceTally }) {
  const t = useT()
  const rows = [
    [t('system.move.tally.bots'), before?.bots.length, after.bots.length],
    [t('system.move.tally.conversations'), before?.conversations, after.conversations],
    [t('system.move.tally.routines'), before?.routines, after.routines],
    [t('system.move.tally.skills'), before?.skills, after.skills],
  ] as const
  return (
    <table className="main-move-signins main-move-tally">
      <caption>{t('system.move.whatMoved')}</caption>
      <thead>
        <tr>
          <th scope="col" />
          <th scope="col">{t('system.move.before')}</th>
          <th scope="col">{t('system.move.now')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, was, now]) => (
          <tr key={label} data-mismatch={was !== undefined && was !== now ? true : undefined}>
            <th scope="row">{label}</th>
            <td>{was ?? '–'}</td>
            <td>{now}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function TestMessage({ api, tally }: { api: ServerDevicesApi; tally: MainDeviceTally }) {
  const t = useT()
  const [bot, setBot] = useState(tally.bots[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const id = useId()
  if (tally.bots.length === 0) return null
  const send = async () => {
    setBusy(true)
    setResult(null)
    const sent = await api.test(bot)
    setBusy(false)
    setResult(sent.ok ? { ok: true, text: sent.reply } : { ok: false, text: sent.error })
  }
  return (
    <div className="main-move-test">
      <div className="inline-controls">
        <label className="sr-only" htmlFor={id}>
          {t('system.move.bot')}
        </label>
        <select
          id={id}
          className="text-input"
          value={bot}
          disabled={busy}
          onChange={(event) => setBot(event.target.value)}
        >
          {tally.bots.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="runs-button"
          disabled={busy || bot === ''}
          onClick={() => void send()}
        >
          {busy ? t('system.move.waitingReply') : t('system.move.sendTest')}
        </button>
      </div>
      {result && (
        <p
          className="main-move-reply"
          data-ok={result.ok}
          role={result.ok ? 'status' : 'alert'}
          aria-label={result.ok ? t('system.move.reply') : undefined}
        >
          {result.text}
        </p>
      )}
    </div>
  )
}

export function MainDeviceMove({
  device,
  api,
  move,
  moved,
  onGoBack,
  onClose,
}: {
  device: ServerDevice
  api: ServerDevicesApi
  move: Move | null
  moved: boolean
  onGoBack(): void
  onClose(): void
}) {
  const t = useT()
  const container = usePortalContainer()
  const titleId = useId()
  const [step, setStep] = useState<Step>({ kind: 'check' })
  const [draft, setDraft] = useState(() => defaultDraft(device))
  const [check, setCheck] = useState<MainDeviceCheck | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [after, setAfter] = useState<MainDeviceTally | null>(null)
  const [reached, setReached] = useState(-1)
  const reach = reachOf(draft)
  const reachError = classifyServerReachError(reach)
  const ours = step.kind === 'move' || step.kind === 'reconnect' ? step.id : null
  const current = move && move.id === ours ? move : null
  const phaseIndex = current ? PHASE_ROWS.findIndex((entry) => entry.phase === current.phase) : -1
  const seen = moved && ours ? PHASE_ROWS.length - 1 : phaseIndex
  if (seen > reached) setReached(seen)
  const handedOver = Math.max(seen, reached) === PHASE_ROWS.length - 1

  const reconnect = async (id: string, before: MainDeviceTally | null, to: ClassifyServerReach) => {
    setStep({ kind: 'reconnect', id, before, error: null })
    const result = await api.reconnect({ move: id, reach: to })
    if (!result.ok) {
      setStep({ kind: 'reconnect', id, before, error: result.error })
      return
    }
    setStep({ kind: 'done', before })
    const tally = await api.tally()
    if (tally.ok) setAfter(tally.tally)
  }

  const switched = useRef<string | null>(null)
  useEffect(() => {
    if (step.kind !== 'move' || !handedOver || switched.current === step.id) return
    switched.current = step.id
    void reconnect(step.id, step.before, reach)
  })

  const runCheck = async () => {
    setBusy(true)
    setError(null)
    setCheck(null)
    const result = await api.check({ target: device.id, reach })
    setBusy(false)
    if (result.ok) setCheck(result.check)
    else setError(result.error)
  }

  const start = async (confirmed: MainDeviceCheck) => {
    setBusy(true)
    setError(null)
    const before = await api.tally()
    const started = await api.move({
      target: device.id,
      reach,
      withoutSecrets: !confirmed.secrets.carry,
    })
    setBusy(false)
    if (!started.ok) {
      setStep({ kind: 'check' })
      setError(started.error)
      return
    }
    setReached(-1)
    setStep({ kind: 'move', id: started.move.id, before: before.ok ? before.tally : null })
  }

  const blocked = check === null || check.blockers.length > 0
  const cancelled = current?.phase === 'cancelled'
  const running = step.kind === 'move' && !cancelled

  return (
    <Dialog.Root open onOpenChange={(open) => !open && !running && onClose()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="runs-dialog-overlay" />
        <Dialog.Content
          className="runs-dialog place-dialog main-move-dialog"
          aria-labelledby={titleId}
          aria-describedby={undefined}
          data-step={step.kind}
        >
          <Dialog.Title className="runs-dialog-title" id={titleId}>
            {t('system.move.title', { name: device.name })}
          </Dialog.Title>
          {step.kind === 'check' && (
            <>
              <p className="runs-dialog-description">
                {t('system.move.howReach', { name: device.name })}
              </p>
              <ReachFields
                draft={draft}
                disabled={busy}
                onChange={(next) => {
                  setDraft(next)
                  setCheck(null)
                  setError(null)
                }}
              />
              {check && <CheckResult check={check} target={device.name} />}
            </>
          )}
          {step.kind === 'confirm' && <Confirmation check={step.check} target={device.name} />}
          {(step.kind === 'move' || step.kind === 'reconnect' || step.kind === 'done') && (
            <Rows rows={progressRows(current, Math.max(seen, reached), step, reach, device.name)} />
          )}
          {step.kind === 'reconnect' && step.error && (
            <>
              <p className="runs-dialog-description">
                {t('system.move.chooseReach', { name: device.name })}
              </p>
              <ReachFields draft={draft} disabled={false} onChange={setDraft} />
            </>
          )}
          {step.kind === 'done' && (
            <>
              <p className="runs-dialog-description" role="status">
                {t('system.move.connectedTo', { name: device.name })}
              </p>
              {after && <Tally before={step.before} after={after} />}
              {after && <TestMessage api={api} tally={after} />}
            </>
          )}
          {error && (
            <p className="place-stage-line main-move-error" role="alert">
              {error}
            </p>
          )}
          <div className="runs-dialog-actions">
            {step.kind === 'check' && (
              <>
                <button type="button" className="runs-button" onClick={onClose}>
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  className="runs-button"
                  disabled={busy || reachError !== null}
                  onClick={() => void runCheck()}
                >
                  {busy
                    ? t('system.connection.checking')
                    : check
                      ? t('system.move.checkAgain')
                      : t('system.move.check')}
                </button>
                <button
                  type="button"
                  className="runs-button runs-button-primary"
                  disabled={busy || blocked}
                  onClick={() => check && setStep({ kind: 'confirm', check })}
                >
                  {t('system.move.move')}
                </button>
              </>
            )}
            {step.kind === 'confirm' && (
              <>
                <button
                  type="button"
                  className="runs-button"
                  disabled={busy}
                  onClick={() => setStep({ kind: 'check' })}
                >
                  {t('common.back')}
                </button>
                <button
                  type="button"
                  className="runs-button runs-button-primary"
                  data-variant="danger"
                  disabled={busy}
                  onClick={() => void start(step.check)}
                >
                  {busy ? t('system.move.starting') : t('system.move.move')}
                </button>
              </>
            )}
            {step.kind === 'move' && cancelled && (
              <>
                <button type="button" className="runs-button" onClick={onClose}>
                  {t('common.close')}
                </button>
                <button
                  type="button"
                  className="runs-button runs-button-primary"
                  onClick={() => {
                    setStep({ kind: 'check' })
                    void runCheck()
                  }}
                >
                  {t('common.tryAgain')}
                </button>
              </>
            )}
            {step.kind === 'reconnect' && step.error && (
              <>
                <button type="button" className="runs-button" onClick={onClose}>
                  {t('common.close')}
                </button>
                <button
                  type="button"
                  className="runs-button runs-button-primary"
                  disabled={reachError !== null}
                  onClick={() => void reconnect(step.id, step.before, reach)}
                >
                  {t('common.tryAgain')}
                </button>
              </>
            )}
            {step.kind === 'done' && (
              <>
                <button type="button" className="runs-button" onClick={onGoBack}>
                  {t('system.move.goBack')}
                </button>
                <button type="button" className="runs-button runs-button-primary" onClick={onClose}>
                  {t('common.done')}
                </button>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
