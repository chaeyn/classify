import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { COMMENT_TEXT_MAX } from '@chaeyn/classify-protocol'
import type { CommentRef } from '../../shared/assistant'
import { useT } from '../i18n'
import { commentExcerpt } from './commentSelection'
import { isImeComposing } from './escapeStop'
import { Icon } from './icons'

export function ComposerCommentChips({
  comments,
  onSave,
  onRemove,
  onReveal,
}: {
  comments: CommentRef[]
  onSave(index: number, comment: string): void
  onRemove(index: number): void
  onReveal(comment: CommentRef): void
}) {
  const t = useT()
  const [editing, setEditing] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (editing === null) return
    const element = inputRef.current
    if (!element) return
    element.focus()
    element.select()
  }, [editing])

  if (comments.length === 0) return null

  const activeEditing = editing !== null && editing < comments.length ? editing : null
  const closeEditor = () => {
    setEditing(null)
    setDraft('')
  }
  const saveEditor = (index: number) => {
    onSave(index, draft.trim())
    closeEditor()
  }
  const onEditorKeyDown = (event: KeyboardEvent<HTMLInputElement>, index: number) => {
    if (event.key === 'Enter') {
      if (isImeComposing(event.nativeEvent)) return
      event.preventDefault()
      event.stopPropagation()
      saveEditor(index)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeEditor()
    }
  }

  return (
    <div
      className="comment-chip-list composer-comment-chips"
      role="group"
      aria-label={t('chat.comments.groupLabel')}
    >
      {comments.map((comment, index) => {
        const quote = commentExcerpt(comment.quote)
        const text = comment.comment?.trim()
        const editingThis = activeEditing === index
        return (
          <div
            key={`${comment.source}:${String(comment.occurrence)}:${String(index)}`}
            className="comment-chip composer-comment-chip"
            data-editing={editingThis || undefined}
          >
            {editingThis ? (
              <div className="comment-chip-editor">
                <input
                  ref={inputRef}
                  className="comment-chip-input"
                  type="text"
                  value={draft}
                  placeholder={t('chat.comments.editPlaceholder')}
                  aria-label={t('chat.comments.editLabel', { quote })}
                  maxLength={COMMENT_TEXT_MAX}
                  onChange={(event) => setDraft(event.target.value.slice(0, COMMENT_TEXT_MAX))}
                  onKeyDown={(event) => onEditorKeyDown(event, index)}
                />
                <button
                  type="button"
                  className="comment-chip-save"
                  onClick={() => saveEditor(index)}
                >
                  {t('chat.comments.save')}
                </button>
                <button type="button" className="comment-chip-cancel" onClick={closeEditor}>
                  {t('chat.comments.cancel')}
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  className="comment-chip-edit"
                  aria-label={t('chat.comments.editLabel', { quote })}
                  onClick={() => {
                    setEditing(index)
                    setDraft(comment.comment ?? '')
                  }}
                >
                  <span className="comment-chip-quote">{quote}</span>
                  <span className="comment-chip-text" data-empty={text ? undefined : true}>
                    {text || t('chat.comments.quoteOnly')}
                  </span>
                </button>
                <button
                  type="button"
                  className="comment-chip-action"
                  aria-label={t('chat.comments.reveal')}
                  onClick={() => onReveal(comment)}
                >
                  <Icon name="reply" size={12} />
                </button>
                <button
                  type="button"
                  className="comment-chip-action comment-chip-remove"
                  aria-label={t('chat.comments.remove')}
                  onClick={() => onRemove(index)}
                >
                  <Icon name="close" size={12} />
                </button>
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}
