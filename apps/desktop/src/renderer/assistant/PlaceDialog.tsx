import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useId, useState } from 'react'
import {
  placeError,
  type PlaceStage,
  type ServerPlace,
  type SetupPlaceApi,
} from '../../shared/setup'
import { usePortalContainer } from './context'
import { Icon } from './icons'
import {
  applyPlaceEvent,
  failedStage,
  finishPlaceRun,
  STAGE_LABELS,
  STAGE_STATES,
  startPlaceRun,
  type PlaceRun,
} from './placeRun'
import { t, useT, type MessageKey } from '../i18n'

export type PlaceChoice = ServerPlace['kind']

const TITLES: Record<PlaceChoice, MessageKey> = {
  local: 'sidebar.getStarted.place.local',
  ssh: 'sidebar.place.title.ssh',
  address: 'sidebar.getStarted.place.address',
}

function plan(place: ServerPlace): string[] {
  switch (place.kind) {
    case 'local':
      return [
        t('sidebar.place.plan.localCheck'),
        t('sidebar.place.plan.localInstall'),
        t('sidebar.place.plan.localPair'),
      ]
    case 'ssh': {
      const host = place.host || t('sidebar.place.theHost')
      return [
        t('sidebar.place.plan.sshCheck', { host }),
        t('sidebar.place.plan.sshInstall', { host }),
        t('sidebar.place.plan.sshPair'),
      ]
    }
    case 'address':
      return [t('sidebar.place.plan.addressCheck'), t('sidebar.place.plan.addressPair')]
  }
}

export function StageMark({ state }: { state: PlaceRun['rows'][number]['state'] }) {
  if (state === 'done') return <Icon name="check" size={12} />
  if (state === 'failed') return <span aria-hidden="true">!</span>
  return null
}

function Stages({ run }: { run: PlaceRun }) {
  const t = useT()
  return (
    <ol className="place-stages">
      {run.rows.map((row) => (
        <li key={row.stage} className="place-stage" data-state={row.state}>
          <span className="place-stage-mark" aria-hidden="true">
            <StageMark state={row.state} />
          </span>
          <span className="place-stage-label">
            {t(STAGE_LABELS[row.stage])}
            <span className="sr-only">, {t(STAGE_STATES[row.state])}</span>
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

function PlaceFields({
  hosts,
  place,
  onChange,
}: {
  hosts: readonly string[]
  place: ServerPlace
  onChange(place: ServerPlace): void
}) {
  const t = useT()
  const listId = useId()
  if (place.kind === 'ssh') {
    return (
      <label className="place-field">
        <span>{t('sidebar.place.sshHost')}</span>
        <input
          className="text-input"
          aria-label={t('sidebar.place.sshHost')}
          list={listId}
          spellCheck={false}
          autoComplete="off"
          placeholder={t('sidebar.place.sshHostPlaceholder')}
          value={place.host}
          onChange={(event) => onChange({ kind: 'ssh', host: event.target.value })}
        />
        <datalist id={listId}>
          {hosts.map((host) => (
            <option key={host} value={host} />
          ))}
        </datalist>
      </label>
    )
  }
  if (place.kind === 'address') {
    return (
      <>
        <label className="place-field">
          <span>{t('sidebar.place.address')}</span>
          <input
            className="text-input"
            aria-label={t('sidebar.place.serverAddress')}
            spellCheck={false}
            autoComplete="off"
            placeholder="wss://classify.example.com"
            value={place.url}
            onChange={(event) => onChange({ ...place, url: event.target.value })}
          />
        </label>
        <label className="place-field">
          <span>{t('sidebar.place.pairingCode')}</span>
          <input
            className="text-input"
            aria-label={t('sidebar.place.pairingCode')}
            spellCheck={false}
            autoComplete="off"
            value={place.code}
            onChange={(event) => onChange({ ...place, code: event.target.value })}
          />
          <small>{t('sidebar.place.pairingHint')}</small>
        </label>
      </>
    )
  }
  return null
}

function initialPlace(choice: PlaceChoice): ServerPlace {
  if (choice === 'ssh') return { kind: 'ssh', host: '' }
  if (choice === 'address') return { kind: 'address', url: '', code: '' }
  return { kind: 'local' }
}

function trimmed(place: ServerPlace): ServerPlace {
  if (place.kind === 'ssh') return { kind: 'ssh', host: place.host.trim() }
  if (place.kind === 'address') {
    return { kind: 'address', url: place.url.trim(), code: place.code.trim() }
  }
  return place
}

type Props = {
  choice: PlaceChoice
  api: SetupPlaceApi
  onClose(): void
}

export function PlaceDialog({ choice, api, onClose }: Props) {
  const t = useT()
  const container = usePortalContainer()
  const titleId = useId()
  const [place, setPlace] = useState<ServerPlace>(() => initialPlace(choice))
  const [hosts, setHosts] = useState<readonly string[]>([])
  const [run, setRun] = useState<PlaceRun | null>(null)
  const running = run?.result === 'running'

  useEffect(() => {
    if (choice !== 'ssh') return
    let live = true
    void api.placeHosts().then(
      (found) => live && setHosts(found),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [api, choice])

  useEffect(
    () =>
      api.onPlaceEvent((event) =>
        setRun((current) =>
          current?.result === 'running' ? applyPlaceEvent(current, event) : current,
        ),
      ),
    [api],
  )

  const go = async (from: PlaceStage) => {
    const target = trimmed(place)
    setPlace(target)
    setRun((last) => startPlaceRun(target, from, last))
    const outcome = await api.placeServer(target, from).catch((error: unknown) => ({
      kind: 'failed' as const,
      stage: from,
      reason: error instanceof Error ? error.message : String(error),
    }))
    setRun((current) => (current ? finishPlaceRun(current, outcome) : current))
  }

  const close = () => {
    if (running) void api.cancelPlace()
    onClose()
  }

  const invalid = placeError(trimmed(place))
  const retryFrom = run ? failedStage(run) : null

  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="runs-dialog-overlay" />
        <Dialog.Content
          className="runs-dialog place-dialog"
          aria-labelledby={titleId}
          aria-describedby={undefined}
          data-choice={choice}
        >
          <Dialog.Title className="runs-dialog-title" id={titleId}>
            {t(TITLES[choice])}
          </Dialog.Title>
          {run === null ? (
            <>
              <PlaceFields hosts={hosts} place={place} onChange={setPlace} />
              <p className="runs-dialog-description">{t('sidebar.place.planIntro')}</p>
              <ol className="place-plan">
                {plan(trimmed(place)).map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </>
          ) : (
            <Stages run={run} />
          )}
          {run?.notes.map((note) => (
            <p key={note} className="place-note" role="note">
              {note}
            </p>
          ))}
          {run?.result === 'connected' ? (
            <p className="runs-dialog-description" role="status">
              {t('sidebar.place.connected')}
            </p>
          ) : null}
          <div className="runs-dialog-actions">
            {run === null ? (
              <>
                <button type="button" className="runs-button" onClick={close}>
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  className="runs-button runs-button-primary"
                  disabled={invalid !== null}
                  onClick={() => void go('check')}
                >
                  {choice === 'address'
                    ? t('sidebar.place.pair')
                    : t('sidebar.place.installAndConnect')}
                </button>
              </>
            ) : running ? (
              <button type="button" className="runs-button" onClick={() => void api.cancelPlace()}>
                {t('common.cancel')}
              </button>
            ) : run.result === 'connected' ? (
              <button type="button" className="runs-button runs-button-primary" onClick={onClose}>
                {t('common.done')}
              </button>
            ) : (
              <>
                <button type="button" className="runs-button" onClick={onClose}>
                  {t('sidebar.place.chooseAnother')}
                </button>
                <button
                  type="button"
                  className="runs-button runs-button-primary"
                  onClick={() => void go(retryFrom ?? 'check')}
                >
                  {t('common.tryAgain')}
                </button>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
