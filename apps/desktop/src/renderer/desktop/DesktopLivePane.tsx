import { useEffect, useState, type FormEvent } from 'react'
import { desktopBotFromRef } from '../../shared/linux-desktop'
import { setDesktopPaneBot } from '../workspace/workspaceStore'
import { useT, type MessageKey } from '../i18n'
import './desktop-live.css'

const BOT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/

export function DesktopLivePane({ paneId, refValue }: { paneId: string; refValue: string }) {
  const t = useT()
  const bot = desktopBotFromRef(refValue)
  const [url, setUrl] = useState('')
  const [paused, setPaused] = useState(false)
  const [problem, setProblem] = useState<string | { readonly key: MessageKey }>('')
  const [draft, setDraft] = useState('')
  const api = window.classify?.linuxDesktop
  const unavailable = bot.length > 0 && api === undefined
  const shown = unavailable
    ? t('workspace.desktop.unavailable')
    : typeof problem === 'string'
      ? problem
      : t(problem.key)

  useEffect(() => {
    if (bot.length === 0 || api === undefined) return undefined
    let gone = false
    void api.view(bot).then((result) => {
      if (gone) return
      if (!result.ok) {
        setProblem(result.error)
        return
      }
      setProblem(result.url.length === 0 ? { key: 'workspace.desktop.onDevice' } : '')
      setUrl(result.url)
      setPaused(result.paused)
    })
    return () => {
      gone = true
    }
  }, [api, bot])

  async function change(next: 'takeover' | 'handback'): Promise<void> {
    const api = window.classify?.linuxDesktop
    if (!api || bot.length === 0) return
    const result = next === 'takeover' ? await api.takeover(bot) : await api.handback(bot)
    if (!result.ok) {
      setProblem(result.error)
      return
    }
    setPaused(result.paused)
    setProblem('')
  }

  function open(event: FormEvent): void {
    event.preventDefault()
    if (!BOT_ID.test(draft)) {
      setProblem({ key: 'workspace.desktop.enterBotId' })
      return
    }
    setProblem('')
    setDesktopPaneBot(paneId, draft)
  }

  if (bot.length === 0) {
    return (
      <form className="desktop-live-form" onSubmit={open}>
        <label>
          {t('workspace.desktop.bot')}
          <input value={draft} onChange={(event) => setDraft(event.target.value)} />
        </label>
        <button type="submit">{t('common.open')}</button>
        {shown ? <p className="desktop-live-problem">{shown}</p> : null}
      </form>
    )
  }

  return (
    <div className="desktop-live">
      <div className="desktop-live-bar">
        <button type="button" onClick={() => void change('takeover')} disabled={paused}>
          {t('workspace.desktop.takeOver')}
        </button>
        <button type="button" onClick={() => void change('handback')} disabled={!paused}>
          {t('workspace.desktop.handBack')}
        </button>
      </div>
      {shown ? <p className="desktop-live-problem">{shown}</p> : null}
      <iframe
        className="desktop-live-frame"
        title={t('workspace.desktop.frame')}
        src={url || 'about:blank'}
        sandbox="allow-scripts allow-forms allow-popups allow-downloads"
      />
    </div>
  )
}
