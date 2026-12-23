import * as Dialog from '@radix-ui/react-dialog'
import { SOUL_HEADINGS, type SoulChange, type SoulSection } from '@chaeyn/classify-protocol'
import { useMemo, useState } from 'react'
import { useT } from '../i18n'
import { usePortalContainer } from './context'
import { diffSoulText, type DiffRow, type DiffSegment } from './soulDiff'
import { IconButton } from './ui'

interface SoulDiffDialogProps {
  section: SoulSection
  change?: SoulChange
  error?: string
  missing?: boolean
  onClose(): void
}

function renderSegments(segments: readonly DiffSegment[], kind: 'removed' | 'added') {
  return segments.map((segment, index) =>
    segment.changed ? (
      <mark key={index} className="soul-diff-word" data-kind={kind}>
        {segment.text}
      </mark>
    ) : (
      <span key={index}>{segment.text}</span>
    ),
  )
}

function DiffLine({ row }: { row: DiffRow }) {
  const marker = row.kind === 'added' ? '+' : row.kind === 'removed' ? '-' : ' '
  const content =
    row.kind === 'removed' ? (
      <del className="soul-diff-del">
        {row.segments ? renderSegments(row.segments, 'removed') : row.text || '\u00a0'}
      </del>
    ) : row.kind === 'added' ? (
      <ins className="soul-diff-ins">
        {row.segments ? renderSegments(row.segments, 'added') : row.text || '\u00a0'}
      </ins>
    ) : (
      <span>{row.text || '\u00a0'}</span>
    )
  return (
    <div className="soul-diff-line" data-kind={row.kind}>
      <span className="soul-diff-marker" aria-hidden="true">
        {marker}
      </span>
      <span className="soul-diff-content">{content}</span>
    </div>
  )
}

export function SoulDiffDialog({ section, change, error, missing, onClose }: SoulDiffDialogProps) {
  const t = useT()
  const container = usePortalContainer()
  const [mode, setMode] = useState<'diff' | 'full'>('diff')
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set())
  const diff = useMemo(() => (change ? diffSoulText(change.before, change.after) : null), [change])
  const heading = SOUL_HEADINGS[section]

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="modal soul-diff" aria-describedby={undefined}>
            <header className="modal-header soul-diff-header">
              <div className="soul-diff-heading">
                <Dialog.Title className="modal-title">
                  {t('chat.soul.title', { section: heading })}
                </Dialog.Title>
                {diff && (
                  <span
                    className="soul-diff-stats"
                    aria-label={t('chat.soul.diffStats', {
                      added: diff.added,
                      removed: diff.removed,
                    })}
                  >
                    <span className="soul-diff-stat" data-kind="added" aria-hidden="true">
                      +{diff.added}
                    </span>
                    <span className="soul-diff-stat" data-kind="removed" aria-hidden="true">
                      −{diff.removed}
                    </span>
                  </span>
                )}
              </div>
              <div className="soul-diff-controls">
                {change && (
                  <button
                    type="button"
                    className="link-button soul-diff-toggle"
                    aria-pressed={mode === 'full'}
                    onClick={() => setMode((current) => (current === 'diff' ? 'full' : 'diff'))}
                  >
                    {mode === 'diff' ? t('chat.soul.full') : t('chat.soul.diff')}
                  </button>
                )}
                <Dialog.Close asChild>
                  <IconButton label={t('common.close')} icon="close" iconSize={16} />
                </Dialog.Close>
              </div>
            </header>
            {change && diff ? (
              mode === 'full' ? (
                <div className="soul-diff-body">
                  <h4>{t('chat.soul.before')}</h4>
                  <p className="soul-diff-text" data-side="before">
                    {change.before || t('sidebar.info.soulEmpty')}
                  </p>
                  <h4>{t('chat.soul.after')}</h4>
                  <p className="soul-diff-text" data-side="after">
                    {change.after || t('sidebar.info.soulEmpty')}
                  </p>
                </div>
              ) : (
                <div className="soul-diff-body">
                  {diff.blocks.length === 0 ? (
                    <p className="bot-info-note">{t('chat.soul.noChanges')}</p>
                  ) : (
                    <div className="soul-diff-lines" role="region" aria-label={t('chat.soul.diff')}>
                      {diff.blocks.map((block, index) => {
                        if (block.kind === 'row') {
                          return <DiffLine key={index} row={block.row} />
                        }
                        if (expanded.has(index)) {
                          return block.rows.map((row, rowIndex) => (
                            <DiffLine key={`${index}-${rowIndex}`} row={row} />
                          ))
                        }
                        return (
                          <button
                            key={index}
                            type="button"
                            className="soul-diff-collapse"
                            onClick={() =>
                              setExpanded((prev) => {
                                const next = new Set(prev)
                                next.add(index)
                                return next
                              })
                            }
                          >
                            {t('chat.soul.unchangedLines', { count: block.rows.length })}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            ) : (
              <p className="bot-info-note">
                {error ? error : missing ? t('chat.soul.notFound') : t('sidebar.info.soulLoading')}
              </p>
            )}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
