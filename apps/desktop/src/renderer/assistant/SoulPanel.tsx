import { SOUL_HEADINGS, SOUL_SECTIONS, type SoulChange } from '@chaeyn/classify-protocol'
import { useState } from 'react'
import type { SoulDecision } from '../../shared/soul'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { useT } from '../i18n'
import { SoulDiffDialog } from './SoulDiffDialog'
import { changeSoul, getSoulApi, useSoul } from './soulClient'

export function SoulPanel({ bot }: { bot: string }) {
  const t = useT()
  const feature = useServerFeature('bot.soul.get')
  if (feature.kind === 'missing') return <UpdateNeeded missing={feature.missing} />
  if (feature.kind === 'checking') {
    return <p className="bot-info-note">{t('sidebar.info.soulLoading')}</p>
  }
  if (!getSoulApi()) return <p className="bot-info-note">{t('sidebar.info.soulOffline')}</p>
  return <SoulBody bot={bot} />
}

function SoulBody({ bot }: { bot: string }) {
  const t = useT()
  const { loaded, reload } = useSoul(bot)
  const [viewing, setViewing] = useState<SoulChange | null>(null)
  if (loaded.state === 'loading')
    return <p className="bot-info-note">{t('sidebar.info.soulLoading')}</p>
  if (loaded.state === 'failed') {
    if (loaded.result.code === 'outdated') return <UpdateNeeded missing={loaded.result.missing} />
    if (loaded.result.code === 'offline') {
      return <p className="bot-info-note">{t('sidebar.info.soulOffline')}</p>
    }
    return (
      <p className="status-line" data-tone="error" role="alert">
        <span className="status-line-dot" aria-hidden="true" />
        {loaded.result.error}
      </p>
    )
  }
  const { soul, changes } = loaded.view
  const act = async (change: SoulChange, action: 'revert' | SoulDecision) => {
    const done = await changeSoul(bot, change.id, action, (error) =>
      t('sidebar.info.soulCouldnt', { error }),
    )
    if (done) reload()
  }
  return (
    <div className="bot-info-soul">
      <p className="bot-info-note">{t('sidebar.info.soulNote')}</p>
      <dl className="bot-info-soul-sections">
        {SOUL_SECTIONS.map((section) => (
          <div key={section} className="bot-info-soul-section">
            <dt>{SOUL_HEADINGS[section]}</dt>
            <dd data-empty={soul.sections[section] === '' ? 'true' : undefined}>
              {soul.sections[section] || t('sidebar.info.soulEmpty')}
            </dd>
          </div>
        ))}
      </dl>
      {soul.extra !== '' && <p className="bot-info-soul-extra">{soul.extra}</p>}
      <p className="bot-info-note" data-over={soul.bytes > soul.cap ? 'true' : undefined}>
        {t('sidebar.info.soulSize', { bytes: soul.bytes, cap: soul.cap })}
      </p>
      <h4 className="bot-info-soul-history-title">{t('sidebar.info.soulHistory')}</h4>
      {changes.length === 0 ? (
        <p className="bot-info-note">{t('sidebar.info.soulNoHistory')}</p>
      ) : (
        <ul className="bot-info-soul-history">
          {changes.map((change) => (
            <li key={change.id}>
              <div className="bot-info-soul-change">
                <span>{SOUL_HEADINGS[change.section]}</span>
                <span className="bot-info-note">
                  {t(`sidebar.info.soulSource.${change.source}`)}
                  {', '}
                  {t(`sidebar.info.soulStatus.${change.status}`)}
                  {', '}
                  <time dateTime={change.createdAt}>
                    {new Date(change.createdAt).toLocaleString()}
                  </time>
                </span>
              </div>
              <span className="bot-info-soul-actions">
                <button type="button" className="link-button" onClick={() => setViewing(change)}>
                  {t('chat.soul.view')}
                </button>
                {change.status === 'applied' && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => void act(change, 'revert')}
                  >
                    {t('sidebar.info.soulRevert')}
                  </button>
                )}
                {change.status === 'pending' && (
                  <>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => void act(change, 'approve')}
                    >
                      {t('sidebar.info.soulApprove')}
                    </button>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => void act(change, 'deny')}
                    >
                      {t('sidebar.info.soulDeny')}
                    </button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {viewing && (
        <SoulDiffDialog
          section={viewing.section}
          change={viewing}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  )
}
