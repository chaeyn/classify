import { useEffect, useRef } from 'react'
import { useT } from '../i18n'
import { isImeComposing } from './escapeStop'
import { IconButton } from './ui'

interface ChatFindBarProps {
  readonly query: string
  readonly status: string
  readonly scope: string
  readonly canSearchOlder: boolean
  readonly searchingOlder: boolean
  readonly canNavigate: boolean
  readonly focusTick: number
  readonly onQueryChange: (query: string) => void
  readonly onNext: () => void
  readonly onPrevious: () => void
  readonly onSearchOlder: () => void
  readonly onClose: () => void
}

export function ChatFindBar({
  query,
  status,
  scope,
  canSearchOlder,
  searchingOlder,
  canNavigate,
  focusTick,
  onQueryChange,
  onNext,
  onPrevious,
  onSearchOlder,
  onClose,
}: ChatFindBarProps) {
  const t = useT()
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusTick])

  const keepFocus = (action: () => void) => {
    action()
    inputRef.current?.focus({ preventScroll: true })
  }

  return (
    <div className="chat-find" role="search" aria-label={t('chat.find.label')}>
      <input
        ref={inputRef}
        className="chat-find-input"
        type="search"
        value={query}
        placeholder={t('chat.find.placeholder')}
        aria-label={t('chat.find.label')}
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event.nativeEvent)) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onClose()
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            event.stopPropagation()
            if (event.shiftKey) onPrevious()
            else onNext()
          }
        }}
      />
      <span className="chat-find-status" aria-live="polite">
        {status}
      </span>
      <span className="chat-find-scope">{scope}</span>
      {canSearchOlder && (
        <button
          type="button"
          className="chat-find-older"
          disabled={searchingOlder}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => keepFocus(onSearchOlder)}
        >
          {searchingOlder ? t('chat.find.searchingOlder') : t('chat.find.searchOlder')}
        </button>
      )}
      <div className="chat-find-navigation">
        <IconButton
          label={t('chat.find.previous')}
          icon="chevronDown"
          iconSize={14}
          hintSide="bottom"
          className="icon-button chat-find-button"
          disabled={!canNavigate}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => keepFocus(onPrevious)}
        />
        <IconButton
          label={t('chat.find.next')}
          icon="chevronUp"
          iconSize={14}
          hintSide="bottom"
          className="icon-button chat-find-button"
          disabled={!canNavigate}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => keepFocus(onNext)}
        />
        <IconButton
          label={t('chat.find.close')}
          icon="close"
          iconSize={14}
          hintSide="bottom"
          className="icon-button chat-find-button"
          onClick={onClose}
        />
      </div>
    </div>
  )
}
