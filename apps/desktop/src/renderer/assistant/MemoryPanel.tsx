import * as Dialog from '@radix-ui/react-dialog'
import { lazy, Suspense, useEffect, useState } from 'react'
import type { MemoryApi, MemoryFile, MemorySnapshot } from '../../shared/memory'
import { useAssistant, useAssistantState, usePortalContainer } from './context'
import { Icon } from './icons'
import { useT } from '../i18n'
import { speakUpForBudget } from './memorySpeakUp'
import { selectCurrentAgent } from './store'

const Markdown = lazy(() => import('./Markdown').then((mod) => ({ default: mod.Markdown })))

type Mode = 'edit' | 'preview'

type Draft = {
  content: string
  mode: Mode
  status: string | null
  failed: boolean
  saving: boolean
  confirm: boolean
}

function emptyDraft(content: string): Draft {
  return { content, mode: 'preview', status: null, failed: false, saving: false, confirm: false }
}

function FileEditor({
  file,
  canWrite,
  api,
  agentId,
  where,
  onReloaded,
}: {
  file: MemoryFile
  canWrite: boolean
  api: MemoryApi
  agentId: string
  where: string
  onReloaded: (next: MemoryFile) => void
}) {
  const t = useT()
  const container = usePortalContainer()
  const [draft, setDraft] = useState(() => emptyDraft(file.content))
  const dirty = draft.content !== file.content

  const save = async () => {
    setDraft((current) => ({ ...current, saving: true, confirm: false, status: null }))
    const result = await api.save({
      agentId,
      name: file.name,
      content: draft.content,
      expectedHash: file.hash,
    })
    if (result.ok) {
      onReloaded(result.file)
      setDraft({ ...emptyDraft(result.file.content), status: t('work.memory.saved') })
      return
    }
    if (result.code === 'conflict') {
      onReloaded(result.file)
      setDraft({
        ...emptyDraft(result.file.content),
        status: t('work.memory.conflict', { where }),
        failed: true,
      })
      return
    }
    setDraft((current) => ({
      ...current,
      saving: false,
      status: t('work.memory.notSaved', { reason: result.reason }),
      failed: true,
    }))
  }

  return (
    <section className="memory-file" aria-labelledby={`memory-${file.name}`}>
      <header className="memory-file-header">
        <h3 className="rail-card-title" id={`memory-${file.name}`}>
          <Icon name="file" size={14} />
          {file.name}
          {file.missing && <span className="memory-missing">{t('work.memory.missing')}</span>}
        </h3>
        <div
          className="filter-chips"
          role="group"
          aria-label={t('work.memory.viewLabel', { name: file.name })}
        >
          <button
            type="button"
            className="filter-chip"
            aria-pressed={draft.mode === 'edit'}
            disabled={!canWrite}
            onClick={() => setDraft((current) => ({ ...current, mode: 'edit' }))}
          >
            {t('common.edit')}
          </button>
          <button
            type="button"
            className="filter-chip"
            aria-pressed={draft.mode === 'preview'}
            onClick={() => setDraft((current) => ({ ...current, mode: 'preview' }))}
          >
            {t('work.memory.preview')}
          </button>
        </div>
      </header>
      {draft.mode === 'edit' && canWrite ? (
        <textarea
          className="memory-editor"
          value={draft.content}
          spellCheck={false}
          aria-label={t('work.memory.editFile', { name: file.name })}
          onChange={(event) =>
            setDraft((current) => ({
              ...current,
              content: event.target.value,
              status: null,
              failed: false,
            }))
          }
        />
      ) : draft.content.trim() ? (
        <div className="memory-preview">
          <Suspense fallback={<p className="plain-text">{draft.content}</p>}>
            <Markdown text={draft.content} />
          </Suspense>
        </div>
      ) : (
        <p className="rail-empty">
          {file.missing ? t('work.memory.noFile', { where }) : t('work.memory.emptyFile')}
        </p>
      )}
      <footer className="memory-file-footer">
        {draft.status && (
          <p className="memory-note" role={draft.failed ? 'alert' : 'status'}>
            {draft.status}
          </p>
        )}
        {canWrite && (
          <div className="memory-actions">
            <button
              type="button"
              className="text-button"
              disabled={!dirty || draft.saving}
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  content: file.content,
                  status: null,
                  failed: false,
                }))
              }
            >
              {t('work.memory.reset')}
            </button>
            <Dialog.Root
              open={draft.confirm}
              onOpenChange={(open) =>
                setDraft((current) => ({ ...current, confirm: open && dirty && !current.saving }))
              }
            >
              <Dialog.Trigger asChild>
                <button
                  type="button"
                  className="text-button"
                  data-variant="primary"
                  disabled={!dirty || draft.saving}
                >
                  {draft.saving ? t('common.saving') : t('common.save')}
                </button>
              </Dialog.Trigger>
              <Dialog.Portal container={container}>
                <Dialog.Overlay className="scrim" data-align="center">
                  <Dialog.Content className="memory-dialog">
                    <Dialog.Title className="memory-dialog-title">
                      {t('work.memory.saveTitle', { name: file.name })}
                    </Dialog.Title>
                    <Dialog.Description className="memory-dialog-description">
                      {t('work.memory.saveDescription', { where })}
                    </Dialog.Description>
                    <div className="memory-dialog-actions">
                      <Dialog.Close asChild>
                        <button type="button" className="text-button">
                          {t('common.cancel')}
                        </button>
                      </Dialog.Close>
                      <button
                        type="button"
                        className="text-button"
                        data-variant="primary"
                        onClick={() => void save()}
                      >
                        {t('common.save')}
                      </button>
                    </div>
                  </Dialog.Content>
                </Dialog.Overlay>
              </Dialog.Portal>
            </Dialog.Root>
          </div>
        )}
      </footer>
    </section>
  )
}

function JournalList({ journals }: { journals: readonly MemoryFile[] }) {
  const t = useT()
  const [open, setOpen] = useState<string | null>(journals[0]?.name ?? null)
  if (journals.length === 0) {
    return <p className="rail-empty">{t('work.memory.noJournals')}</p>
  }
  return (
    <ul className="memory-journals">
      {journals.map((journal) => {
        const expanded = open === journal.name
        return (
          <li key={journal.name} className="memory-journal">
            <button
              type="button"
              className="memory-journal-toggle"
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? null : journal.name)}
            >
              <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />
              {journal.name.replace(/^memory\//, '')}
            </button>
            {expanded && (
              <div className="memory-preview">
                {journal.content.trim() ? (
                  <Suspense fallback={<p className="plain-text">{journal.content}</p>}>
                    <Markdown text={journal.content} />
                  </Suspense>
                ) : (
                  <p className="rail-empty">{t('work.memory.emptyJournal')}</p>
                )}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function applyFile(snapshot: MemorySnapshot, file: MemoryFile): MemorySnapshot {
  if (file.kind === 'profile') return { ...snapshot, profile: file }
  if (file.kind === 'notes') return { ...snapshot, notes: file }
  return {
    ...snapshot,
    journals: snapshot.journals.map((journal) => (journal.name === file.name ? file : journal)),
  }
}

function MemoryPanelBody({
  agentId,
  api,
  where,
  onBudgetWarning,
}: {
  agentId: string
  api: MemoryApi
  where: string
  onBudgetWarning?: (assessment: NonNullable<MemorySnapshot['loading']>) => void
}) {
  const t = useT()
  const [snapshot, setSnapshot] = useState<MemorySnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void api.load(agentId).then((result) => {
      if (cancelled) return
      if ('error' in result) {
        setError(result.error)
        setSnapshot(null)
        return
      }
      setSnapshot(result)
      setError(null)
      if (result.loading) onBudgetWarning?.(result.loading)
    })
    return () => {
      cancelled = true
    }
  }, [agentId, api, onBudgetWarning])

  if (error) {
    return (
      <p className="rail-empty" role="alert">
        {error}
      </p>
    )
  }
  if (!snapshot) {
    return <p className="rail-empty">{t('work.memory.loading')}</p>
  }

  const canWrite = snapshot.access.canWrite
  const readOnlyReason = snapshot.access.canWrite ? null : snapshot.access.reason

  return (
    <div className="rail-cards memory-panel">
      {readOnlyReason && (
        <p className="memory-banner" role="status">
          {readOnlyReason}
        </p>
      )}
      <FileEditor
        file={snapshot.profile}
        canWrite={canWrite}
        api={api}
        agentId={agentId}
        where={where}
        onReloaded={(file) =>
          setSnapshot((current) => (current ? applyFile(current, file) : current))
        }
      />
      <FileEditor
        file={snapshot.notes}
        canWrite={canWrite}
        api={api}
        agentId={agentId}
        where={where}
        onReloaded={(file) =>
          setSnapshot((current) => (current ? applyFile(current, file) : current))
        }
      />
      <section className="memory-file" aria-labelledby="memory-journals">
        <h3 className="rail-card-title" id="memory-journals">
          <Icon name="clock" size={14} />
          {t('work.memory.recentJournal')}
        </h3>
        <JournalList journals={snapshot.journals} />
      </section>
    </div>
  )
}

export function MemoryPanel() {
  const t = useT()
  const { memory: api, store } = useAssistant()
  const state = useAssistantState()
  const agent = selectCurrentAgent(state)

  if (!agent) {
    return <p className="rail-empty">{t('work.memory.selectBot')}</p>
  }
  if (!api) {
    return <p className="rail-empty">{t('work.memory.needsDesktop')}</p>
  }
  return (
    <MemoryPanelBody
      key={agent.id}
      agentId={agent.id}
      api={api}
      where="Classify Server"
      onBudgetWarning={(assessment) => {
        const event = speakUpForBudget(agent.id, assessment)
        if (event) store.dispatch({ type: 'local-events', events: [event] })
      }}
    />
  )
}
