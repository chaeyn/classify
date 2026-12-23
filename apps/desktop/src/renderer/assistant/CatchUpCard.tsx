import type { CatchUp, CatchUpItem } from '@chaeyn/classify-protocol'
import { useContext } from 'react'
import { useT } from '../i18n'
import { Icon, type IconName } from './icons'
import { ThreadContext } from './thread-context'
import { IconButton } from './ui'
import './catch-up.css'

const ICONS: Record<CatchUpItem['kind'], IconName> = {
  worker: 'check',
  file: 'file',
  note: 'check',
  ask: 'chat',
  approval: 'shield',
  failed: 'alert',
  question: 'chat',
}

export function CatchUpCard({ view, onDismiss }: { view: CatchUp; onDismiss(): void }) {
  const t = useT()
  const thread = useContext(ThreadContext)
  const list = (items: readonly CatchUpItem[], label: string) =>
    items.length > 0 && (
      <>
        <h3 className="catch-up-label">{label}</h3>
        <ul className="catch-up-items" aria-label={label}>
          {items.map((item, index) => (
            <li key={`${item.message}-${String(index)}`}>
              <button
                type="button"
                className="catch-up-item"
                data-kind={item.kind}
                onClick={() => thread.jumpTo(item.message)}
              >
                <Icon name={ICONS[item.kind]} size={14} />
                <span>{t(`chat.catchUp.item.${item.kind}`, { text: item.text })}</span>
              </button>
            </li>
          ))}
        </ul>
      </>
    )
  return (
    <section className="catch-up" aria-label={t('chat.catchUp.label')} data-source={view.source}>
      <div className="catch-up-card">
        <div className="catch-up-head">
          <h2 className="catch-up-title">{t('chat.catchUp.title')}</h2>
          <span className="catch-up-count">{t('chat.catchUp.count', { count: view.count })}</span>
          <IconButton
            label={t('chat.catchUp.dismiss')}
            icon="close"
            iconSize={14}
            size="sm"
            className="icon-button catch-up-dismiss"
            onClick={onDismiss}
          />
        </div>
        <div className="catch-up-body">
          {list(view.done, t('chat.catchUp.done'))}
          {list(view.decide, t('chat.catchUp.decide'))}
          {view.decide.length === 0 && (
            <p className="catch-up-nothing">{t('chat.catchUp.nothing')}</p>
          )}
        </div>
      </div>
    </section>
  )
}
