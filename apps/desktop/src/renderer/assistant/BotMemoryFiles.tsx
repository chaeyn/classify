import { useCallback, useEffect, useState } from 'react'
import type { MemoryItemSummary } from '../../shared/memory'
import { useT } from '../i18n'
import { useAssistant } from './context'
import { ConfirmDelete } from './MemoryFileDialogs'
import {
  MEMORY_FILE_KINDS,
  MEMORY_FILE_KIND_DESCRIPTION,
  MEMORY_FILE_KIND_LABEL,
  formatBytes,
  formatUpdatedAt,
  type MemoryFileKind,
} from './memorySettingsText'

type MemoryFileRow = {
  readonly type: MemoryFileKind
  readonly item: MemoryItemSummary
}

type FileLoaded = {
  readonly agentId: string
  readonly canWrite: boolean
  readonly writeReason: string | null
  readonly files: readonly MemoryFileRow[]
}

type Status = { readonly text: string; readonly failed: boolean }

type Confirm = { readonly kind: 'file'; readonly row: MemoryFileRow } | { readonly kind: 'all' }

export function BotMemoryFiles({ agentId }: { agentId: string }) {
  const t = useT()
  const { memory } = useAssistant()
  const [loadedState, setLoadedState] = useState<FileLoaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<Confirm | null>(null)

  const reload = useCallback(async (): Promise<FileLoaded | { error: string }> => {
    if (!memory) return { error: t('memory.needsServer') }
    const snapshot = await memory.load(agentId)
    if ('error' in snapshot) return { error: snapshot.error }
    const lists = await Promise.all(
      MEMORY_FILE_KINDS.map(async (type) => ({
        type,
        result: await memory.listByType(agentId, type),
      })),
    )
    const files: MemoryFileRow[] = []
    for (const { type, result } of lists) {
      if ('error' in result) return { error: result.error }
      for (const item of result.items) {
        if (!item.missing && item.size !== 0) files.push({ type, item })
      }
    }
    return {
      agentId,
      canWrite: snapshot.access.canWrite,
      writeReason: snapshot.access.canWrite ? null : snapshot.access.reason,
      files,
    }
  }, [agentId, memory, t])

  useEffect(() => {
    let cancelled = false
    void reload().then((next) => {
      if (cancelled) return
      setConfirm(null)
      setStatus(null)
      if ('error' in next) {
        setError(next.error)
        setLoadedState(null)
        return
      }
      setError(null)
      setLoadedState(next)
    })
    return () => {
      cancelled = true
    }
  }, [reload])

  if (!memory) return null

  const refresh = async (message?: Status | null) => {
    const next = await reload()
    if ('error' in next) {
      setError(next.error)
      setLoadedState(null)
      return
    }
    setError(null)
    setLoadedState(next)
    if (message !== undefined) setStatus(message)
  }

  const deleteFile = async (row: MemoryFileRow) => {
    if (!loadedState || !memory || busy) return
    setConfirm(null)
    setBusy(true)
    setStatus(null)
    const result = await memory.deleteItem({
      agentId: loadedState.agentId,
      name: row.item.name,
      expectedHash: row.item.hash,
    })
    setBusy(false)
    if (!result.ok) {
      if (result.code === 'conflict')
        await refresh({ text: t('memory.conflictReloaded'), failed: true })
      else setStatus({ text: t('memory.clearFailed', { name: row.item.name }), failed: true })
      return
    }
    setLoadedState({
      ...loadedState,
      files: loadedState.files.filter((entry) => entry !== row),
    })
    setStatus({ text: t('memory.deleted'), failed: false })
  }

  const deleteAllFiles = async () => {
    if (!loadedState || !memory || busy) return
    setConfirm(null)
    setBusy(true)
    setStatus({ text: t('memory.clearing'), failed: false })
    let removed = 0
    let failed = false
    for (const row of loadedState.files) {
      const result = await memory.deleteItem({
        agentId: loadedState.agentId,
        name: row.item.name,
        expectedHash: row.item.hash,
      })
      if (result.ok) removed += 1
      else if (result.code !== 'conflict') failed = true
    }
    setBusy(false)
    await refresh(
      failed
        ? { text: t('memory.clearFailed', { name: t('memory.filesTitle') }), failed: true }
        : { text: t('memory.clearedFiles', { count: removed }), failed: false },
    )
  }

  return (
    <>
      <section className="settings-group memory-files-group" aria-label={t('memory.filesTitle')}>
        <h4 className="settings-group-title">{t('memory.filesTitle')}</h4>
        <p className="settings-lede">{t('memory.filesDescription')}</p>
        <div className="settings-card">
          {error && (
            <p className="settings-card-note" role="alert">
              {error}
            </p>
          )}
          {!loadedState && !error && <p className="settings-card-note">{t('common.loading')}</p>}
          {loadedState && (
            <>
              <div className="settings-row memory-settings-summary">
                <div className="settings-row-text">
                  <span className="settings-row-label">
                    {t('memory.itemCount', { count: loadedState.files.length })}
                  </span>
                </div>
                {loadedState.canWrite && (
                  <div className="settings-row-actions">
                    <button
                      type="button"
                      className="text-button"
                      data-variant="danger"
                      disabled={loadedState.files.length === 0 || busy}
                      onClick={() => setConfirm({ kind: 'all' })}
                    >
                      {t('memory.deleteAll')}
                    </button>
                  </div>
                )}
              </div>
              {!loadedState.canWrite && loadedState.writeReason && (
                <p className="settings-card-note">{loadedState.writeReason}</p>
              )}
              {status && (
                <p
                  className="settings-card-note"
                  data-tone={status.failed ? 'danger' : undefined}
                  role={status.failed ? 'alert' : 'status'}
                >
                  {status.text}
                </p>
              )}
              <ul className="memory-settings-list">
                {loadedState.files.map((row) => (
                  <li key={row.item.name} className="settings-row memory-settings-item">
                    <div className="settings-row-text">
                      <span className="settings-row-label">
                        {t(MEMORY_FILE_KIND_LABEL[row.type])}
                      </span>
                      <span className="settings-row-description memory-meta">
                        <span>{t(MEMORY_FILE_KIND_DESCRIPTION[row.type])}</span>
                        <span>{row.item.name}</span>
                        <span>{formatBytes(row.item.size)}</span>
                        <span>{formatUpdatedAt(row.item.updatedAtMs)}</span>
                      </span>
                    </div>
                    {loadedState.canWrite && (
                      <div className="settings-row-actions">
                        <button
                          type="button"
                          className="text-button"
                          data-variant="danger"
                          disabled={busy}
                          onClick={() => setConfirm({ kind: 'file', row })}
                        >
                          {t('common.delete')}
                        </button>
                      </div>
                    )}
                  </li>
                ))}
                {loadedState.files.length === 0 && (
                  <li className="settings-row memory-settings-empty">{t('memory.noFiles')}</li>
                )}
              </ul>
            </>
          )}
        </div>
      </section>
      {confirm?.kind === 'file' && (
        <ConfirmDelete
          title={t('memory.confirm.deleteFile')}
          path={confirm.row.item.name}
          confirmWord={t('common.delete')}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void deleteFile(confirm.row)}
        />
      )}
      {confirm?.kind === 'all' && (
        <ConfirmDelete
          title={t('memory.confirm.deleteAllFiles')}
          confirmWord={t('memory.filesTitle')}
          extraCodeAck={loadedState?.files.some((row) => row.type === 'artifacts-code') ?? false}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void deleteAllFiles()}
        />
      )}
    </>
  )
}
