import { ANTIGRAVITY_ACCOUNTS_FEATURE } from '@chaeyn/classify-protocol'
import { useState, type ReactNode } from 'react'
import type { ClassifyServerStatus } from '../../shared/connection'
import { type GetStartedStep, type GetStartedStepId } from '../../shared/get-started'
import {
  macServerActive,
  type MacServerApi,
  type MacServerStatus,
  type MacServerStep,
} from '../../shared/mac-server'
import type { SetupPlaceApi } from '../../shared/setup'
import type { SubscriptionsApi, SubscriptionsSnapshot } from '../../shared/subscriptions'
import { Icon } from './icons'
import { LanguagePicker } from './LanguagePicker'
import { ConnectPanel } from './ModelsProviders'
import { macSetupRows } from './macSetup'
import { PlaceDialog, StageMark, type PlaceChoice } from './PlaceDialog'
import { STAGE_STATES } from './placeRun'
import { useT, type MessageKey } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'

type Action = {
  readonly label: string
  readonly primary?: boolean
  run(): void
}

type GetStartedAccountConnect = {
  readonly api: SubscriptionsApi
  readonly snapshot: SubscriptionsSnapshot
  readonly onOpenConnection?: () => void
}

type Props = {
  steps: readonly GetStartedStep[]
  status: ClassifyServerStatus
  placeApi: SetupPlaceApi | null
  mac?: MacServerStatus
  macApi?: MacServerApi | null
  onOpenConnection(): void
  onOpenAccount(): void
  onNewBot(): void
  onDesignBots?(): void
  onSkip(): void
  onOpenBot?(): void
  chatBotName?: string | null
  accountConnect?: GetStartedAccountConnect | null
  offers?: ReactNode
  namePrompt?: ReactNode
  designNotice?: ReactNode
}

const STATE_LABELS: Record<GetStartedStep['state'], MessageKey> = {
  done: 'sidebar.getStarted.state.done',
  current: 'sidebar.getStarted.state.current',
  waiting: 'sidebar.getStarted.state.waiting',
}

const PLACES: readonly { choice: PlaceChoice; title: MessageKey; detail: MessageKey }[] = [
  {
    choice: 'local',
    title: 'sidebar.getStarted.place.local',
    detail: 'sidebar.getStarted.place.localDetail',
  },
  {
    choice: 'ssh',
    title: 'sidebar.getStarted.place.ssh',
    detail: 'sidebar.getStarted.place.sshDetail',
  },
  {
    choice: 'address',
    title: 'sidebar.getStarted.place.address',
    detail: 'sidebar.getStarted.place.addressDetail',
  },
]

function PlaceCards({
  choices = PLACES.map((place) => place.choice),
  label = 'sidebar.getStarted.whereLabel',
  onPick,
}: {
  choices?: readonly PlaceChoice[]
  label?: MessageKey
  onPick(choice: PlaceChoice): void
}) {
  const t = useT()
  return (
    <div className="place-cards" role="group" aria-label={t(label)}>
      {PLACES.filter((place) => choices.includes(place.choice)).map((place) => (
        <button
          key={place.choice}
          type="button"
          className="place-card"
          data-choice={place.choice}
          onClick={() => onPick(place.choice)}
        >
          <span className="place-card-title">{t(place.title)}</span>
          <span className="place-card-detail">{t(place.detail)}</span>
        </button>
      ))}
    </div>
  )
}

const MAC_STEPS: Record<MacServerStep, MessageKey> = {
  copy: 'sidebar.getStarted.mac.copy',
  swap: 'sidebar.getStarted.mac.swap',
  start: 'sidebar.getStarted.mac.start',
  connect: 'sidebar.getStarted.mac.connect',
  join: 'sidebar.getStarted.mac.join',
}

function MacSetup({
  status,
  onRetry,
  onPick,
}: {
  status: MacServerStatus
  onRetry(): void
  onPick(choice: PlaceChoice): void
}) {
  const t = useT()
  const [other, setOther] = useState(status.kind === 'ready' && status.role !== 'main')
  return (
    <div className="mac-setup">
      <ol className="place-stages" aria-label={t('sidebar.getStarted.mac.rows')}>
        {macSetupRows(status).map((row) => {
          const line =
            row.reason ??
            (status.kind === 'waiting' && row.state === 'running'
              ? t('sidebar.getStarted.mac.waiting', { count: status.workers })
              : null)
          return (
            <li key={row.step} className="place-stage" data-state={row.state}>
              <span className="place-stage-mark" aria-hidden="true">
                <StageMark state={row.state} />
              </span>
              <span className="place-stage-label">
                {t(MAC_STEPS[row.step])}
                <span className="sr-only">, {t(STAGE_STATES[row.state])}</span>
              </span>
              {line ? (
                <span
                  className="place-stage-line"
                  data-kind={row.reason === null ? 'note' : undefined}
                  role={row.state === 'failed' ? 'alert' : undefined}
                >
                  {line}
                </span>
              ) : null}
            </li>
          )
        })}
      </ol>
      {status.kind === 'failed' ? (
        <div className="get-started-actions">
          <button type="button" className="text-button" data-variant="primary" onClick={onRetry}>
            {t('common.tryAgain')}
          </button>
        </div>
      ) : null}
      {other ? (
        <PlaceCards
          choices={['ssh', 'address']}
          label="sidebar.getStarted.mac.otherLabel"
          onPick={onPick}
        />
      ) : (
        <button
          type="button"
          className="link-button mac-setup-other"
          onClick={() => setOther(true)}
        >
          {t('sidebar.getStarted.mac.other')}
        </button>
      )}
    </div>
  )
}

export function GetStarted({
  steps,
  status,
  placeApi,
  mac = { kind: 'unsupported' },
  macApi = null,
  onOpenConnection,
  onOpenAccount,
  onNewBot,
  onDesignBots,
  onSkip,
  onOpenBot,
  chatBotName = null,
  accountConnect = null,
  offers,
  namePrompt,
  designNotice,
}: Props) {
  const t = useT()
  const antigravityFeature = useServerFeature(ANTIGRAVITY_ACCOUNTS_FEATURE)
  const [choice, setChoice] = useState<PlaceChoice | null>(null)
  const [connectOpen, setConnectOpen] = useState(false)
  const onMac = macServerActive(mac) && macApi !== null
  const waitingOnServer = !onMac && (status.kind === 'connecting' || status.kind === 'reconnecting')
  const pick = (picked: PlaceChoice) => {
    if (picked === 'local' && mac.kind === 'off' && macApi) void macApi.setRun(true)
    else if (placeApi) setChoice(picked)
    else onOpenConnection()
  }
  const actions: Record<GetStartedStepId, readonly Action[]> = {
    language: [],
    server: waitingOnServer
      ? [{ label: t('sidebar.getStarted.openConnection'), run: onOpenConnection }]
      : [],
    account: [
      accountConnect
        ? {
            label: t('sidebar.getStarted.connectAccount'),
            primary: true,
            run: () => setConnectOpen((open) => !open),
          }
        : { label: t('sidebar.getStarted.connectAccount'), primary: true, run: onOpenAccount },
    ],
    bot: [
      { label: t('sidebar.getStarted.step.bot'), primary: true, run: onNewBot },
      ...(onDesignBots ? [{ label: t('sidebar.getStarted.designBots'), run: onDesignBots }] : []),
    ],
    chat:
      chatBotName && onOpenBot
        ? [
            {
              label: t('sidebar.getStarted.openBot', { name: chatBotName }),
              primary: true,
              run: onOpenBot,
            },
          ]
        : [],
  }

  return (
    <div className="conversation-empty get-started">
      <h2 className="page-title">{t('sidebar.getStarted.title')}</h2>
      <p className="page-subtitle">{t('sidebar.getStarted.subtitle')}</p>
      <ol className="get-started-steps">
        {steps.map((step, index) => (
          <li
            key={step.id}
            className="get-started-step"
            data-state={step.state}
            aria-current={step.state === 'current' ? 'step' : undefined}
          >
            <span className="get-started-mark" aria-hidden="true">
              {step.state === 'done' ? <Icon name="check" size={14} /> : String(index + 1)}
            </span>
            <div className="get-started-text">
              <span className="get-started-title">
                {step.title}
                <span className="sr-only">, {t(STATE_LABELS[step.state])}</span>
              </span>
              <span className="get-started-detail">{step.detail}</span>
            </div>
            {step.id === 'language' ? (
              <div className="get-started-language">
                <LanguagePicker />
              </div>
            ) : null}
            {step.state === 'current' && actions[step.id].length > 0 ? (
              <div className="get-started-actions">
                {actions[step.id].map((action) => (
                  <button
                    key={action.label}
                    type="button"
                    className="text-button"
                    data-variant={action.primary ? 'primary' : undefined}
                    onClick={action.run}
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            ) : null}
            {step.id === 'server' && step.state === 'current' && onMac && macApi ? (
              <MacSetup status={mac} onRetry={() => void macApi.retry()} onPick={pick} />
            ) : null}
            {step.id === 'server' && step.state === 'current' && !onMac && !waitingOnServer ? (
              <PlaceCards onPick={pick} />
            ) : null}
            {step.id === 'bot' && step.state === 'current' ? designNotice : null}
            {step.id === 'account' && step.state === 'current' && accountConnect && connectOpen ? (
              <div className="get-started-connect">
                <ConnectPanel
                  snapshot={accountConnect.snapshot}
                  api={accountConnect.api}
                  antigravityFeature={antigravityFeature}
                  onOpenConnection={accountConnect.onOpenConnection ?? onOpenConnection}
                  onClose={() => setConnectOpen(false)}
                  testOnSave
                />
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      {offers}
      {namePrompt}
      <button type="button" className="link-button" onClick={onSkip}>
        {t('sidebar.getStarted.skip')}
      </button>
      {choice && placeApi ? (
        <PlaceDialog choice={choice} api={placeApi} onClose={() => setChoice(null)} />
      ) : null}
    </div>
  )
}
