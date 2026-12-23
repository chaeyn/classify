import { lazy, Suspense, useEffect, useState } from 'react'
import type { FeatureMissing } from '@chaeyn/classify-protocol'
import { notePathFromRef, notesRef } from '../../shared/artifact-ref'
import {
  noteTitle,
  type VaultEntry,
  type VaultHit,
  type VaultNote,
  type VaultResult,
} from '../../shared/vault'
import { NoteLinkContext } from '../assistant/noteLink'
import { Icon } from '../assistant/icons'
import { useT } from '../i18n'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import type { PaneNode } from '../workspace/splitTree'
import { setArtifactPaneRef } from '../workspace/workspaceStore'
import { getVaultApi } from './client'
import { previewMarkdown } from './preview'
import './notes.css'

const Markdown = lazy(() =>
  import('../assistant/Markdown').then((mod) => ({ default: mod.Markdown })),
)

type Loaded<T> =
  | { state: 'loading' }
  | { state: 'ready'; value: T }
  | { state: 'missing' }
  | { state: 'outdated'; missing: FeatureMissing }
  | { state: 'failed'; error: string }

type Save =
  | { state: 'idle' }
  | { state: 'saving' }
  | { state: 'saved' }
  | { state: 'stale' }
  | { state: 'failed'; error: string }

function useLoaded<T>(
  key: string,
  load: (key: string) => Promise<Loaded<T>>,
  refreshOnFocus = false,
): Loaded<T> {
  const [loaded, setLoaded] = useState<{ key: string; value: Loaded<T> } | null>(null)
  const [focus, setFocus] = useState(0)
  useEffect(() => {
    if (!refreshOnFocus) return
    const bump = (): void => setFocus((count) => count + 1)
    window.addEventListener('focus', bump)
    return () => window.removeEventListener('focus', bump)
  }, [refreshOnFocus])
  useEffect(() => {
    let live = true
    void load(key).then((value) => live && setLoaded({ key, value }))
    return () => {
      live = false
    }
  }, [key, load, focus])
  return loaded?.key === key ? loaded.value : { state: 'loading' }
}

function loadedOf<T>(result: VaultResult<T>): Loaded<T> {
  if (result.ok) return { state: 'ready', value: result.value }
  if (result.code === 'outdated') return { state: 'outdated', missing: result.missing }
  if (result.code === 'not_found') return { state: 'missing' }
  return { state: 'failed', error: result.error }
}

async function loadFolder(folder: string): Promise<Loaded<VaultEntry[]>> {
  return loadedOf(await getVaultApi().list(folder))
}

async function loadHits(query: string): Promise<Loaded<VaultHit[]>> {
  return loadedOf(await getVaultApi().search(query))
}

async function loadNote(path: string): Promise<Loaded<VaultNote>> {
  return loadedOf(await getVaultApi().read(path))
}

type FolderProps = {
  folder: string
  selected: string | null
  onOpen(path: string): void
}

function Folder(props: FolderProps) {
  return <FolderEntries {...props} entries={useLoaded(props.folder, loadFolder, true)} />
}

function FolderEntries({
  folder,
  entries,
  selected,
  onOpen,
}: FolderProps & { entries: Loaded<VaultEntry[]> }) {
  const t = useT()
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  if (entries.state === 'outdated') return <UpdateNeeded missing={entries.missing} />
  if (entries.state === 'failed') {
    return <p className="documents-alert">{t('notes.failed', { error: entries.error })}</p>
  }
  if (entries.state !== 'ready') return null
  if (folder === '' && entries.value.length === 0) {
    return <p className="documents-empty">{t('notes.empty')}</p>
  }
  return (
    <ul className="notes-tree" aria-label={folder === '' ? t('notes.tree') : undefined}>
      {entries.value.map((entry) => {
        if (entry.kind === 'note') {
          return (
            <li key={entry.path}>
              <button
                type="button"
                className="notes-row"
                aria-current={entry.path === selected ? 'page' : undefined}
                onClick={() => onOpen(entry.path)}
              >
                <Icon name="fileText" size={14} />
                <span className="notes-row-title">{entry.title}</span>
              </button>
            </li>
          )
        }
        const expanded = toggled.get(entry.path) ?? selected?.startsWith(`${entry.path}/`) ?? false
        return (
          <li key={entry.path}>
            <button
              type="button"
              className="notes-row"
              aria-expanded={expanded}
              onClick={() => setToggled((current) => new Map(current).set(entry.path, !expanded))}
            >
              <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
              <span className="notes-row-title">{entry.title}</span>
            </button>
            {expanded && <Folder folder={entry.path} selected={selected} onOpen={onOpen} />}
          </li>
        )
      })}
    </ul>
  )
}

function SearchResults({ query, onOpen }: { query: string; onOpen(path: string): void }) {
  const t = useT()
  const hits = useLoaded(query, loadHits, true)
  if (hits.state === 'outdated') return <UpdateNeeded missing={hits.missing} />
  if (hits.state === 'failed') {
    return <p className="documents-alert">{t('notes.failed', { error: hits.error })}</p>
  }
  if (hits.state !== 'ready') return null
  if (hits.value.length === 0) return <p className="documents-empty">{t('notes.noResults')}</p>
  return (
    <ul className="notes-tree">
      {hits.value.map((hit) => (
        <li key={hit.path}>
          <button type="button" className="notes-row notes-hit" onClick={() => onOpen(hit.path)}>
            <span className="notes-row-title">{hit.title}</span>
            {hit.snippet && <span className="notes-hit-snippet">{hit.snippet}</span>}
          </button>
        </li>
      ))}
    </ul>
  )
}

function NoteView({
  note,
  onOpen,
  onReload,
  onSaved,
}: {
  note: VaultNote
  onOpen(path: string): void
  onReload(): void
  onSaved(note: VaultNote): void
}) {
  const t = useT()
  const [mode, setMode] = useState<'preview' | 'edit'>('preview')
  const [draft, setDraft] = useState(note.body)
  const [save, setSave] = useState<Save>({ state: 'idle' })

  const submit = async () => {
    setSave({ state: 'saving' })
    const result = await getVaultApi().write({
      path: note.path,
      body: draft,
      version: note.version,
    })
    if (result.ok) {
      setSave({ state: 'saved' })
      onSaved(result.value)
      return
    }
    setSave(
      result.code === 'conflict' ? { state: 'stale' } : { state: 'failed', error: result.error },
    )
  }

  const openTarget = (target: string) => {
    const link = note.links.find((candidate) => candidate.target === target)
    if (link?.path) onOpen(link.path)
  }

  return (
    <article className="notes-note">
      <header className="notes-note-header">
        <h2 className="notes-note-title">{note.title}</h2>
        <div className="filter-chips">
          <button
            type="button"
            className="filter-chip"
            aria-pressed={mode === 'preview'}
            onClick={() => setMode('preview')}
          >
            {t('notes.preview')}
          </button>
          <button
            type="button"
            className="filter-chip"
            aria-pressed={mode === 'edit'}
            onClick={() => setMode('edit')}
          >
            {t('notes.edit')}
          </button>
        </div>
      </header>
      {mode === 'edit' ? (
        <>
          {save.state === 'stale' && (
            <div
              className="notes-stale"
              role="alert"
              ref={(element) => element?.scrollIntoView?.({ block: 'nearest' })}
            >
              <Icon name="alert" size={16} />
              <p>{t('notes.stale')}</p>
              <button type="button" className="text-button" onClick={onReload}>
                {t('notes.reload')}
              </button>
            </div>
          )}
          <textarea
            className="notes-editor"
            value={draft}
            spellCheck={false}
            aria-label={t('notes.editLabel', { title: note.title })}
            onChange={(event) => {
              setDraft(event.target.value)
              if (save.state === 'saved') setSave({ state: 'idle' })
            }}
          />
          <div className="notes-actions">
            {save.state === 'saved' && (
              <span className="notes-status" role="status">
                {t('notes.saved')}
              </span>
            )}
            {save.state === 'failed' && (
              <span className="documents-alert" role="alert">
                {t('notes.saveFailed', { error: save.error })}
              </span>
            )}
            <button
              type="button"
              className="text-button"
              data-variant="primary"
              disabled={save.state === 'saving' || save.state === 'stale' || draft === note.body}
              onClick={() => void submit()}
            >
              {save.state === 'saving' ? t('notes.saving') : t('common.save')}
            </button>
          </div>
        </>
      ) : (
        <div className="notes-preview">
          <NoteLinkContext.Provider value={openTarget}>
            <Suspense fallback={<p className="plain-text">{note.body}</p>}>
              <Markdown text={previewMarkdown(note.body)} />
            </Suspense>
          </NoteLinkContext.Provider>
        </div>
      )}
      <section className="notes-backlinks" aria-label={t('notes.backlinks')}>
        <h3>{t('notes.backlinks')}</h3>
        {note.backlinks.length === 0 ? (
          <p className="documents-empty">{t('notes.noBacklinks')}</p>
        ) : (
          <ul className="notes-tree">
            {note.backlinks.map((path) => (
              <li key={path}>
                <button type="button" className="notes-row" onClick={() => onOpen(path)}>
                  <Icon name="fileText" size={14} />
                  <span className="notes-row-title">{noteTitle(path)}</span>
                  <span className="notes-row-path">{path}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  )
}

function SelectedNote({
  path,
  onOpen,
  onReload,
}: {
  path: string
  onOpen(path: string): void
  onReload(): void
}) {
  const t = useT()
  const [saved, setSaved] = useState<VaultNote | null>(null)
  const loaded = useLoaded(path, loadNote)
  if (loaded.state === 'loading') return <p className="documents-empty">{t('notes.opening')}</p>
  if (loaded.state === 'missing') return <p className="documents-empty">{t('notes.missing')}</p>
  if (loaded.state === 'outdated')
    return <UpdateNeeded missing={loaded.missing} onUpdated={onReload} />
  if (loaded.state === 'failed') {
    return <p className="documents-alert">{t('notes.failed', { error: loaded.error })}</p>
  }
  return (
    <NoteView note={saved ?? loaded.value} onOpen={onOpen} onReload={onReload} onSaved={setSaved} />
  )
}

function NotesOutdated({ missing }: { missing: FeatureMissing }) {
  return (
    <div className="notes-pane notes-outdated">
      <UpdateNeeded missing={missing} />
    </div>
  )
}

export function NotesPane({ pane }: { pane: PaneNode }) {
  const feature = useServerFeature('vault.call')
  if (feature.kind === 'checking') return <div className="notes-pane" />
  if (feature.kind === 'missing') return <NotesOutdated missing={feature.missing} />
  return <NotesBrowser pane={pane} />
}

function NotesBrowser({ pane }: { pane: PaneNode }) {
  const t = useT()
  const selected = notePathFromRef(pane.ref)
  const [query, setQuery] = useState('')
  const [reloads, setReloads] = useState(0)
  const open = (path: string) => setArtifactPaneRef(pane.id, notesRef(path))
  const searching = query.trim()
  const root = useLoaded('', loadFolder, true)
  if (root.state === 'outdated') return <NotesOutdated missing={root.missing} />
  return (
    <div className="notes-pane">
      <div className="notes-layout">
        <nav className="notes-side" aria-label={t('notes.title')}>
          <input
            type="search"
            className="documents-search"
            aria-label={t('notes.search')}
            placeholder={t('notes.search')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {searching ? (
            <SearchResults query={searching} onOpen={open} />
          ) : (
            <FolderEntries folder="" entries={root} selected={selected} onOpen={open} />
          )}
        </nav>
        <div className="notes-main">
          {selected ? (
            <SelectedNote
              key={`${selected}:${reloads}`}
              path={selected}
              onOpen={open}
              onReload={() => setReloads((count) => count + 1)}
            />
          ) : (
            <p className="documents-empty">{t('notes.pick')}</p>
          )}
        </div>
      </div>
    </div>
  )
}
