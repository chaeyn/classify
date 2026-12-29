import {
  MEMORY_KINDS,
  MEMORY_RETIRE_REASONS,
  type MemoryExternalSource,
  type MemoryKind,
  type MemoryRecord,
  type MemoryRecordSummary,
  type MemoryRetireReason,
  type MemoryScopeKind,
  type MemorySourceFile,
  type MemoryTreeScope,
} from '@chaeyn/classify-protocol'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { MemoryRecordsApi } from '../../shared/memoryRecords'
import { isMemoryRetireReason } from '../../shared/memoryRecords'
import type {
  MemoryDocument,
  MemoryManagementApi,
  MemorySearchResult,
  MemoryTreeResult,
} from '../../shared/memoryManagement'
import { useT, type MessageKey } from '../i18n'
import type { ServerFeature } from '../update/useServerFeature'
import { BotMemoryFiles } from './BotMemoryFiles'
import { ChoiceMenu } from './ChatControls'
import { useAssistantState } from './context'
import { Icon } from './icons'
import { Markdown } from './Markdown'
import {
  MemoryRecordFields,
  correctInputOf,
  draftFromRecord,
  draftReady,
  emptyDraft,
  saveInputOf,
} from './MemoryRecordForm'
import type { MemoryDraft, MemoryDraftTargets, MemoryTarget } from './MemoryRecordForm'
import { KIND_PLURAL_LABEL, SCOPE_TITLE_LABEL, deviceLabel } from './memoryManagementText'
import {
  RECORD_KIND_LABEL,
  RECORD_RETENTION_LABEL,
  RECORD_SCOPE_LABEL,
  RECORD_STATUS_LABEL,
  RETIRE_REASON_LABEL,
  formatRecordDate as formatDate,
} from './memorySettingsText'
import { loadBotTeams, subscribeBotTeams } from './teams'
import { TeamMemoryPanel } from './TeamMemoryPanel'
import { TeamRoutingPanel } from './TeamRoutingPanel'
import { MemoryConfirmDialog } from './memoryManagementUi'

type StatusFilter = 'active' | 'pending' | 'archived'

type SelectedScope = {
  readonly scopeKind: MemoryScopeKind
  readonly scopeRef: string
}

type ExternalFileSelection = {
  readonly sourceId: string
  readonly sourceLabel: string
  readonly deviceId: string
  readonly path: string
}

type Load<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: T }
  | { readonly kind: 'error'; readonly message: string }

type Notice = { readonly sentences: readonly string[]; readonly failed: boolean }

type ScopeOption = {
  readonly scopeKind: MemoryScopeKind
  readonly scopeRef: string
  readonly label: string
  readonly active: number
  readonly pendingReview: number
  readonly archived: number
  readonly byKind: Readonly<Record<MemoryKind, number>>
}

function emptyByKind(): Record<MemoryKind, number> {
  return { fact: 0, decision: 0, preference: 0, procedure: 0, episode: 0 }
}

function scopeOptionOf(
  scope: MemoryTreeScope,
  agents: readonly { readonly id: string; readonly name: string }[],
  teams: readonly { readonly id: string; readonly name: string }[],
  globalLabel: string,
): ScopeOption {
  let label: string
  if (scope.scopeKind === 'global') label = globalLabel
  else if (scope.scopeKind === 'bot') {
    label = agents.find((agent) => agent.id === scope.scopeRef)?.name ?? scope.scopeRef
  } else if (scope.scopeKind === 'team') {
    label = teams.find((team) => team.id === scope.scopeRef)?.name ?? scope.scopeRef
  } else {
    label = scope.scopeRef
  }
  return {
    scopeKind: scope.scopeKind,
    scopeRef: scope.scopeRef,
    label,
    active: scope.active,
    pendingReview: scope.pendingReview,
    archived: scope.archived,
    byKind: scope.byKind,
  }
}

function scopeKey(scopeKind: MemoryScopeKind, scopeRef: string): string {
  return `scope:${scopeKind}:${scopeRef}`
}

function selectionKey(selection: {
  scopeKind: MemoryScopeKind
  scopeRef: string
  kind?: MemoryKind | null
}): string {
  return `${scopeKey(selection.scopeKind, selection.scopeRef)}${selection.kind ? `:${selection.kind}` : ''}`
}

function searchStatusOf(filter: StatusFilter): 'active' | 'pending_review' | 'archived' {
  if (filter === 'pending') return 'pending_review'
  if (filter === 'archived') return 'archived'
  return 'active'
}

function emptyStateText(t: ReturnType<typeof useT>, filter: StatusFilter): string {
  if (filter === 'pending') return t('memory.management.overview.emptyPending')
  if (filter === 'archived') return t('memory.management.overview.emptyArchived')
  return t('memory.management.overview.emptyActive')
}

function ScopeNode({
  option,
  expanded,
  selectedScope,
  selectedKind,
  onToggle,
  onSelect,
}: {
  option: ScopeOption
  expanded: boolean
  selectedScope: SelectedScope
  selectedKind: MemoryKind | null
  onToggle(): void
  onSelect(kind: MemoryKind | null): void
}) {
  const t = useT()
  const selected =
    selectedScope.scopeKind === option.scopeKind && selectedScope.scopeRef === option.scopeRef
  const kindsWithCount = MEMORY_KINDS.filter((kind) => option.byKind[kind] > 0)
  return (
    <div className="memory-tree-scope">
      <div className="memory-tree-row">
        <button
          type="button"
          className="memory-tree-toggle"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? t('memory.management.overview.collapse', { name: option.label })
              : t('memory.management.overview.expand', { name: option.label })
          }
          onClick={onToggle}
        >
          <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
        </button>
        <button
          type="button"
          className="memory-tree-node"
          aria-pressed={selected && selectedKind === null}
          onClick={() => onSelect(null)}
        >
          <span className="memory-tree-node-label">{option.label}</span>
          <span className="memory-tree-count">{option.active}</span>
        </button>
      </div>
      {expanded && kindsWithCount.length > 0 && (
        <div className="memory-tree-kinds">
          {kindsWithCount.map((kind) => (
            <button
              key={kind}
              type="button"
              className="memory-tree-kind"
              aria-pressed={selected && selectedKind === kind}
              onClick={() => onSelect(kind)}
            >
              <span>{t(KIND_PLURAL_LABEL[kind])}</span>
              <span className="memory-tree-count">{option.byKind[kind]}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function PendingListView({
  records,
  scope,
  kind,
  reloadKey,
  onChanged,
}: {
  records: MemoryRecordsApi
  scope: SelectedScope
  kind: MemoryKind | null
  reloadKey: number
  onChanged(notice: Notice): void
}) {
  const t = useT()
  const [state, setState] = useState<Load<readonly MemoryRecordSummary[]>>({ kind: 'loading' })
  const [openId, setOpenId] = useState<string | null>(null)
  const [detailState, setDetailState] = useState<{
    readonly id: string
    readonly state: Load<MemoryRecord>
  } | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void records
      .list({
        status: 'pending_review',
        scopeKind: scope.scopeKind,
        ...(scope.scopeKind === 'global' ? {} : { scopeRef: scope.scopeRef }),
        ...(kind === null ? {} : { kind }),
        limit: 100,
      })
      .then((result) => {
        if (!live) return
        if (!result.ok) {
          setState({
            kind: 'error',
            message: t('memory.management.overview.loadFailed', { reason: result.error }),
          })
          return
        }
        setState({ kind: 'ready', value: result.value.records })
      })
    return () => {
      live = false
    }
  }, [records, scope, kind, reloadKey, t])

  useEffect(() => {
    if (openId === null) return
    let live = true
    void records.read(openId).then((result) => {
      if (!live) return
      setDetailState({
        id: openId,
        state: result.ok
          ? { kind: 'ready', value: result.value.record }
          : {
              kind: 'error',
              message: t('memory.management.overview.detailFailed', { reason: result.error }),
            },
      })
    })
    return () => {
      live = false
    }
  }, [records, openId, t])

  const detail: Load<MemoryRecord> | null =
    openId === null ? null : detailState?.id === openId ? detailState.state : { kind: 'loading' }

  const act = async (
    id: string,
    action: () => Promise<{ ok: true } | { ok: false; error: string }>,
    successKey: MessageKey,
  ) => {
    if (busyId !== null) return
    setBusyId(id)
    const result = await action()
    setBusyId(null)
    if (!result.ok) {
      onChanged({
        sentences: [t('memory.management.overview.actionFailed', { reason: result.error })],
        failed: true,
      })
      return
    }
    onChanged({ sentences: [t(successKey)], failed: false })
  }

  if (state.kind === 'loading') return <p className="settings-card-note">{t('common.loading')}</p>
  if (state.kind === 'error') {
    return (
      <p className="settings-card-note" data-tone="danger" role="alert">
        {state.message}
      </p>
    )
  }
  if (state.value.length === 0) {
    return (
      <p className="settings-empty memory-overview-empty">
        {t('memory.management.overview.emptyPending')}
      </p>
    )
  }
  return (
    <ul className="memory-overview-list">
      {state.value.map((record) => {
        const open = openId === record.id
        return (
          <li key={record.id} className="memory-overview-list-row" data-open={open || undefined}>
            <div className="memory-overview-list-line">
              <button
                type="button"
                className="memory-record-open"
                aria-expanded={open}
                onClick={() => setOpenId(open ? null : record.id)}
              >
                <span className="memory-record-body">
                  <span className="memory-record-summary">{record.summary}</span>
                  <span className="memory-record-meta">
                    <span>{t(RECORD_KIND_LABEL[record.kind])}</span>
                    <span>{t(RECORD_SCOPE_LABEL[record.scopeKind])}</span>
                    <span>{formatDate(record.updatedAt)}</span>
                  </span>
                </span>
                <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} />
              </button>
              <div className="memory-record-row-actions">
                <button
                  type="button"
                  className="text-button"
                  disabled={busyId !== null}
                  onClick={() =>
                    void act(record.id, () => records.approve(record.id), 'memory.records.approved')
                  }
                >
                  {t('memory.records.approve')}
                </button>
                <button
                  type="button"
                  className="text-button"
                  disabled={busyId !== null}
                  onClick={() =>
                    void act(record.id, () => records.reject(record.id), 'memory.records.rejected')
                  }
                >
                  {t('memory.records.reject')}
                </button>
              </div>
            </div>
            {open && (
              <div className="memory-record-detail">
                {!detail || detail.kind === 'loading' ? (
                  <p className="memory-record-detail-note">{t('common.loading')}</p>
                ) : detail.kind === 'error' ? (
                  <p className="memory-record-detail-note" data-tone="danger" role="alert">
                    {detail.message}
                  </p>
                ) : (
                  <p className="memory-record-detail-text">
                    {detail.value.detail ?? detail.value.summary}
                  </p>
                )}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function ArchivedListView({
  records,
  scope,
  kind,
  reloadKey,
  onChanged,
}: {
  records: MemoryRecordsApi
  scope: SelectedScope
  kind: MemoryKind | null
  reloadKey: number
  onChanged(notice: Notice): void
}) {
  const t = useT()
  const [state, setState] = useState<Load<readonly MemoryRecordSummary[]>>({ kind: 'loading' })
  const [openId, setOpenId] = useState<string | null>(null)
  const [detailState, setDetailState] = useState<{
    readonly id: string
    readonly state: Load<MemoryRecord>
  } | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    const base = {
      scopeKind: scope.scopeKind,
      ...(scope.scopeKind === 'global' ? {} : { scopeRef: scope.scopeRef }),
      ...(kind === null ? {} : { kind }),
      limit: 100,
    }
    void Promise.all(
      (['superseded', 'retired', 'expired'] as const).map((status) =>
        records.list({ ...base, status }),
      ),
    ).then((results) => {
      if (!live) return
      const failed = results.find((result) => !result.ok)
      if (failed && !failed.ok) {
        setState({
          kind: 'error',
          message: t('memory.management.overview.loadFailed', { reason: failed.error }),
        })
        return
      }
      const all = results.flatMap((result) => (result.ok ? result.value.records : []))
      all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      setState({ kind: 'ready', value: all })
    })
    return () => {
      live = false
    }
  }, [records, scope, kind, reloadKey, t])

  useEffect(() => {
    if (openId === null) return
    let live = true
    void records.read(openId).then((result) => {
      if (!live) return
      setDetailState({
        id: openId,
        state: result.ok
          ? { kind: 'ready', value: result.value.record }
          : {
              kind: 'error',
              message: t('memory.management.overview.detailFailed', { reason: result.error }),
            },
      })
    })
    return () => {
      live = false
    }
  }, [records, openId, t])

  const detail: Load<MemoryRecord> | null =
    openId === null ? null : detailState?.id === openId ? detailState.state : { kind: 'loading' }

  const restore = async (id: string) => {
    if (busyId !== null) return
    setBusyId(id)
    const result = await records.restore(id)
    setBusyId(null)
    if (!result.ok) {
      onChanged({
        sentences: [t('memory.management.overview.actionFailed', { reason: result.error })],
        failed: true,
      })
      return
    }
    onChanged({ sentences: [t('memory.records.restored')], failed: false })
  }

  if (state.kind === 'loading') return <p className="settings-card-note">{t('common.loading')}</p>
  if (state.kind === 'error') {
    return (
      <p className="settings-card-note" data-tone="danger" role="alert">
        {state.message}
      </p>
    )
  }
  if (state.value.length === 0) {
    return (
      <p className="settings-empty memory-overview-empty">
        {t('memory.management.overview.emptyArchived')}
      </p>
    )
  }
  return (
    <ul className="memory-overview-list">
      {state.value.map((record) => {
        const open = openId === record.id
        const restorable = record.status === 'retired' || record.status === 'expired'
        return (
          <li key={record.id} className="memory-overview-list-row" data-open={open || undefined}>
            <div className="memory-overview-list-line">
              <button
                type="button"
                className="memory-record-open"
                aria-expanded={open}
                onClick={() => setOpenId(open ? null : record.id)}
              >
                <span className="memory-record-body">
                  <span className="memory-record-summary">{record.summary}</span>
                  <span className="memory-record-meta">
                    <span className="memory-archived-badge" data-status={record.status}>
                      {t(RECORD_STATUS_LABEL[record.status])}
                    </span>
                    <span>{t(RECORD_KIND_LABEL[record.kind])}</span>
                    <span>{formatDate(record.updatedAt)}</span>
                  </span>
                </span>
                <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} />
              </button>
              {restorable && (
                <div className="memory-record-row-actions">
                  <button
                    type="button"
                    className="text-button"
                    disabled={busyId !== null}
                    onClick={() => void restore(record.id)}
                  >
                    {t('memory.records.restore')}
                  </button>
                </div>
              )}
            </div>
            {open && (
              <div className="memory-record-detail">
                {!detail || detail.kind === 'loading' ? (
                  <p className="memory-record-detail-note">{t('common.loading')}</p>
                ) : detail.kind === 'error' ? (
                  <p className="memory-record-detail-note" data-tone="danger" role="alert">
                    {detail.message}
                  </p>
                ) : (
                  <p className="memory-record-detail-text">
                    {detail.value.detail ?? detail.value.summary}
                  </p>
                )}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function RecordDetailViewer({
  records,
  recordId,
  targets,
  onChanged,
}: {
  records: MemoryRecordsApi
  recordId: string
  targets: MemoryDraftTargets
  onChanged(notice: Notice): void
}) {
  const t = useT()
  const [state, setState] = useState<Load<MemoryRecord>>({ kind: 'loading' })
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<MemoryDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [retiring, setRetiring] = useState(false)
  const [retireReason, setRetireReason] = useState<MemoryRetireReason>('no_longer_true')

  useEffect(() => {
    let live = true
    void records.read(recordId).then((result) => {
      if (!live) return
      if (!result.ok) {
        setState({
          kind: 'error',
          message: t('memory.management.overview.detailFailed', { reason: result.error }),
        })
        return
      }
      setState({ kind: 'ready', value: result.value.record })
    })
    return () => {
      live = false
    }
  }, [records, recordId, t])

  const record = state.kind === 'ready' ? state.value : null

  const run = async (
    work: () => Promise<{ ok: true } | { ok: false; error: string }>,
    message: string,
  ) => {
    if (busy) return
    setBusy(true)
    const result = await work()
    setBusy(false)
    if (!result.ok) {
      onChanged({
        sentences: [t('memory.management.overview.actionFailed', { reason: result.error })],
        failed: true,
      })
      return
    }
    onChanged({ sentences: [message], failed: false })
  }

  if (state.kind === 'loading') return <p className="settings-card-note">{t('common.loading')}</p>
  if (state.kind === 'error') {
    return (
      <p className="settings-card-note" data-tone="danger" role="alert">
        {state.message}
      </p>
    )
  }
  if (!record) return null

  return (
    <div className="memory-record-viewer">
      <div className="memory-record-viewer-head">
        <h3 className="memory-record-viewer-title">{record.summary}</h3>
        <div className="memory-record-actions">
          {(record.status === 'active' || record.status === 'pending_review') && !editing && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => {
                setDraft(draftFromRecord(record))
                setEditing(true)
                setRetiring(false)
              }}
            >
              {t('memory.records.edit')}
            </button>
          )}
          {record.status === 'active' && !editing && !retiring && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => setRetiring(true)}
            >
              {t('memory.records.retire')}
            </button>
          )}
          {record.status === 'pending_review' && !editing && (
            <>
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() =>
                  void run(() => records.approve(record.id), t('memory.records.approved'))
                }
              >
                {t('memory.records.approve')}
              </button>
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() =>
                  void run(() => records.reject(record.id), t('memory.records.rejected'))
                }
              >
                {t('memory.records.reject')}
              </button>
            </>
          )}
          {(record.status === 'retired' || record.status === 'expired') && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() =>
                void run(() => records.restore(record.id), t('memory.records.restored'))
              }
            >
              {t('memory.records.restore')}
            </button>
          )}
        </div>
      </div>
      <dl className="memory-record-facts">
        <dt>{t('memory.records.scope')}</dt>
        <dd>{t(RECORD_SCOPE_LABEL[record.scopeKind])}</dd>
        <dt>{t('memory.records.kind')}</dt>
        <dd>{t(RECORD_KIND_LABEL[record.kind])}</dd>
        <dt>{t('memory.records.status')}</dt>
        <dd>{t(RECORD_STATUS_LABEL[record.status])}</dd>
        <dt>{t('memory.retention')}</dt>
        <dd>{t(RECORD_RETENTION_LABEL[record.retention])}</dd>
        {record.subject !== null && (
          <>
            <dt>{t('memory.records.subject')}</dt>
            <dd>
              <code>{record.subject}</code>
            </dd>
          </>
        )}
        {record.tags.length > 0 && (
          <>
            <dt>{t('memory.records.tags')}</dt>
            <dd>
              {record.tags.map((tag) => (
                <span key={tag}>{`#${tag}`}</span>
              ))}
            </dd>
          </>
        )}
        <dt>{t('memory.records.updated')}</dt>
        <dd>{formatDate(record.updatedAt, true)}</dd>
        <dt>{t('memory.records.created')}</dt>
        <dd>{formatDate(record.createdAt, true)}</dd>
        {record.retireReason !== null && (
          <>
            <dt>{t('memory.records.reason')}</dt>
            <dd>
              {isMemoryRetireReason(record.retireReason)
                ? t(RETIRE_REASON_LABEL[record.retireReason])
                : record.retireReason}
            </dd>
          </>
        )}
      </dl>
      {record.detail !== null && (
        <div className="memory-record-detail-block">
          <h4 className="memory-record-detail-label">{t('memory.records.detail')}</h4>
          <p className="memory-record-detail-text">{record.detail}</p>
        </div>
      )}
      {editing && draft !== null && (
        <form
          className="memory-record-edit"
          onSubmit={(event) => {
            event.preventDefault()
            if (!draftReady(draft) || busy) return
            void run(async () => {
              const result = await records.correct(correctInputOf(record.id, draft, record))
              return result.ok ? { ok: true } : { ok: false, error: result.error }
            }, t('memory.records.corrected'))
          }}
        >
          <MemoryRecordFields draft={draft} onChange={setDraft} targets={targets} />
          <div className="memory-record-form-actions">
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => {
                setEditing(false)
                setDraft(null)
              }}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="text-button"
              data-variant="primary"
              disabled={busy || !draftReady(draft)}
            >
              {t('memory.records.saveChanges')}
            </button>
          </div>
        </form>
      )}
      {retiring && (
        <form
          className="memory-record-retire"
          onSubmit={(event) => {
            event.preventDefault()
            void run(async () => {
              const result = await records.retire(record.id, retireReason)
              return result.ok ? { ok: true } : { ok: false, error: result.error }
            }, t('memory.records.retired'))
          }}
        >
          <div className="memory-field">
            <span className="memory-field-label">{t('memory.records.reason')}</span>
            <ChoiceMenu
              name={t('memory.records.reason')}
              text={t(RETIRE_REASON_LABEL[retireReason])}
              availability={{ ok: true }}
              items={MEMORY_RETIRE_REASONS.map((reason) => ({
                id: reason,
                label: t(RETIRE_REASON_LABEL[reason]),
              }))}
              value={retireReason}
              align="start"
              side="bottom"
              onSelect={(value) => setRetireReason(value as MemoryRetireReason)}
            />
          </div>
          <div className="memory-record-form-actions">
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => setRetiring(false)}
            >
              {t('common.cancel')}
            </button>
            <button type="submit" className="text-button" data-variant="primary" disabled={busy}>
              {t('memory.records.retire')}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

export function MemoryOverview({
  records,
  api,
  sourceFeature,
  devices,
  onBack,
}: {
  records: MemoryRecordsApi
  api: MemoryManagementApi
  sourceFeature: ServerFeature
  devices: readonly { readonly id: string; readonly name: string }[]
  onBack(): void
}) {
  const t = useT()
  const state = useAssistantState()
  const agents = state.index.agents
  const teams = useSyncExternalStore(subscribeBotTeams, loadBotTeams, loadBotTeams)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active')
  const [selectedScope, setSelectedScope] = useState<SelectedScope>({
    scopeKind: 'global',
    scopeRef: 'default',
  })
  const [selectedKind, setSelectedKind] = useState<MemoryKind | null>(null)
  const [externalFile, setExternalFile] = useState<ExternalFileSelection | null>(null)
  const [recordId, setRecordId] = useState<string | null>(null)
  const [panelMode, setPanelMode] = useState<'document' | 'bot-files' | 'team-panels'>('document')
  const [expanded, setExpanded] = useState<Set<string>>(
    () =>
      new Set([
        'group:bots',
        'group:teams',
        'group:projects',
        'group:external',
        'scope:global:default',
      ]),
  )
  const [reloadKey, setReloadKey] = useState(0)
  const [treeState, setTreeState] = useState<Load<MemoryTreeResult>>({ kind: 'loading' })
  const [rawSources, setRawSources] = useState<readonly MemoryExternalSource[]>([])
  const [sourceFiles, setSourceFiles] = useState<Record<string, Load<readonly MemorySourceFile[]>>>(
    {},
  )
  const [documentLoad, setDocumentLoad] = useState<{
    readonly key: string
    readonly state: Load<MemoryDocument>
  } | null>(null)
  const [editing, setEditing] = useState(false)
  const [editorText, setEditorText] = useState('')
  const [saveBusy, setSaveBusy] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [saveNotice, setSaveNotice] = useState<Notice | null>(null)
  const [actionNotice, setActionNotice] = useState<Notice | null>(null)
  const [unsavedAction, setUnsavedAction] = useState<(() => void) | null>(null)
  const [externalLoad, setExternalLoad] = useState<{
    readonly key: string
    readonly state: Load<{ readonly markdown: string; readonly truncated: boolean }>
  } | null>(null)
  const [searchInput, setSearchInput] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [searchLoad, setSearchLoad] = useState<{
    readonly key: string
    readonly state: Load<MemorySearchResult>
  } | null>(null)
  const [adding, setAdding] = useState(false)
  const [addDraft, setAddDraft] = useState<MemoryDraft | null>(null)
  const [addBusy, setAddBusy] = useState(false)
  const [addNotice, setAddNotice] = useState<Notice | null>(null)

  const sourceReady = sourceFeature.kind === 'ready'
  const sources = sourceReady ? rawSources : []
  const documentActive =
    statusFilter === 'active' &&
    externalFile === null &&
    recordId === null &&
    panelMode === 'document'
  const documentKey = `${selectedScope.scopeKind}:${selectedScope.scopeRef}:${selectedKind ?? 'all'}:${reloadKey}`
  const externalKey = externalFile === null ? '' : `${externalFile.sourceId}:${externalFile.path}`
  const searchActive = debouncedQuery !== ''
  const searchPending = searchInput.trim() !== debouncedQuery
  const searchKey = `${debouncedQuery}:${searchStatusOf(statusFilter)}`
  const documentState: Load<MemoryDocument> =
    documentActive && documentLoad?.key === documentKey ? documentLoad.state : { kind: 'loading' }
  const externalState: Load<{ readonly markdown: string; readonly truncated: boolean }> =
    externalFile !== null && externalLoad?.key === externalKey
      ? externalLoad.state
      : { kind: 'loading' }
  const searchState: { readonly kind: 'idle' } | Load<MemorySearchResult> = !searchActive
    ? { kind: 'idle' }
    : !searchPending && searchLoad?.key === searchKey
      ? searchLoad.state
      : { kind: 'loading' }

  useEffect(() => {
    let live = true
    void api.tree().then((result) => {
      if (!live) return
      if (!result.ok) {
        setTreeState({
          kind: 'error',
          message: t('memory.management.overview.treeFailed', { reason: result.error }),
        })
        return
      }
      setTreeState({ kind: 'ready', value: result.value })
    })
    return () => {
      live = false
    }
  }, [api, reloadKey, t])

  useEffect(() => {
    if (!sourceReady) return
    let live = true
    void api.sources().then((result) => {
      if (!live) return
      setRawSources(result.ok ? result.value.sources : [])
    })
    return () => {
      live = false
    }
  }, [api, sourceReady, reloadKey])

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    if (debouncedQuery === '') return
    let live = true
    const key = `${debouncedQuery}:${searchStatusOf(statusFilter)}`
    void api
      .search({ query: debouncedQuery, status: searchStatusOf(statusFilter), limit: 30 })
      .then((result) => {
        if (!live) return
        setSearchLoad({
          key,
          state: result.ok
            ? { kind: 'ready', value: result.value }
            : {
                kind: 'error',
                message: t('memory.management.overview.searchFailed', { reason: result.error }),
              },
        })
      })
    return () => {
      live = false
    }
  }, [api, debouncedQuery, statusFilter, t])

  useEffect(() => {
    if (!documentActive) return
    let live = true
    const key = documentKey
    void api
      .documentGet({
        scopeKind: selectedScope.scopeKind,
        scopeRef: selectedScope.scopeRef,
        ...(selectedKind === null ? {} : { kind: selectedKind }),
      })
      .then((result) => {
        if (!live) return
        setDocumentLoad({
          key,
          state: result.ok
            ? { kind: 'ready', value: result.value }
            : {
                kind: 'error',
                message: t('memory.management.overview.documentFailed', {
                  reason: result.error,
                }),
              },
        })
      })
    return () => {
      live = false
    }
  }, [
    api,
    documentActive,
    documentKey,
    selectedScope.scopeKind,
    selectedScope.scopeRef,
    selectedKind,
    t,
  ])

  useEffect(() => {
    if (externalFile === null) return
    let live = true
    const key = externalKey
    void api.sourceRead(externalFile.sourceId, externalFile.path).then((result) => {
      if (!live) return
      setExternalLoad({
        key,
        state: result.ok
          ? {
              kind: 'ready',
              value: { markdown: result.value.markdown, truncated: result.value.truncated },
            }
          : {
              kind: 'error',
              message: t('memory.management.overview.externalFailed', { reason: result.error }),
            },
      })
    })
    return () => {
      live = false
    }
  }, [api, externalFile, externalKey, t])

  const options = useMemo<ScopeOption[]>(() => {
    if (treeState.kind !== 'ready') return []
    return treeState.value.scopes.map((scope) =>
      scopeOptionOf(scope, agents, teams, t('memory.management.scope.global')),
    )
  }, [treeState, agents, teams, t])

  const globalOption: ScopeOption = useMemo(() => {
    const found = options.find((option) => option.scopeKind === 'global')
    return (
      found ?? {
        scopeKind: 'global',
        scopeRef: 'default',
        label: t('memory.management.scope.global'),
        active: 0,
        pendingReview: 0,
        archived: 0,
        byKind: emptyByKind(),
      }
    )
  }, [options, t])
  const botOptions = options.filter((option) => option.scopeKind === 'bot')
  const teamOptions = options.filter((option) => option.scopeKind === 'team')
  const projectOptions = options.filter((option) => option.scopeKind === 'project')
  const enabledSources = sources.filter((source) => source.enabled)
  const externalAvailable = sourceReady && enabledSources.length > 0

  const selectedOption = options.find(
    (option) =>
      option.scopeKind === selectedScope.scopeKind && option.scopeRef === selectedScope.scopeRef,
  )
  const scopeLabel = selectedOption?.label ?? t(SCOPE_TITLE_LABEL[selectedScope.scopeKind])

  const projectRefs = useMemo(
    () =>
      options.filter((option) => option.scopeKind === 'project').map((option) => option.scopeRef),
    [options],
  )
  const draftTargets = useMemo<MemoryDraftTargets>(
    () => ({
      bots: agents.map((agent): MemoryTarget => ({ id: agent.id, label: agent.name })),
      teams: teams.map((team): MemoryTarget => ({ id: team.id, label: team.name })),
      botId: selectedScope.scopeKind === 'bot' ? selectedScope.scopeRef : (agents[0]?.id ?? ''),
      teamId: selectedScope.scopeKind === 'team' ? selectedScope.scopeRef : (teams[0]?.id ?? ''),
      projectRef:
        selectedScope.scopeKind === 'project' ? selectedScope.scopeRef : (projectRefs[0] ?? ''),
    }),
    [agents, teams, selectedScope, projectRefs],
  )

  const document = documentState.kind === 'ready' ? documentState.value : null
  const dirty = editing && document !== null && editorText !== document.markdown

  const reload = () => setReloadKey((key) => key + 1)

  const guard = (action: () => void) => {
    if (dirty) {
      setUnsavedAction(() => action)
      return
    }
    action()
  }

  const resetViewerState = () => {
    setEditing(false)
    setEditorText('')
    setSaveBusy(false)
    setSaveError(null)
    setConflict(false)
    setSaveNotice(null)
    setActionNotice(null)
  }

  const selectScope = (nextScope: SelectedScope, nextKind: MemoryKind | null) => {
    guard(() => {
      setSelectedScope(nextScope)
      setSelectedKind(nextKind)
      setExternalFile(null)
      setRecordId(null)
      setPanelMode('document')
      resetViewerState()
      setExpanded((current) =>
        new Set(current).add(scopeKey(nextScope.scopeKind, nextScope.scopeRef)),
      )
    })
  }

  const selectExternal = (selection: ExternalFileSelection) => {
    guard(() => {
      setExternalFile(selection)
      setRecordId(null)
      setSelectedScope({ scopeKind: 'global', scopeRef: 'default' })
      setSelectedKind(null)
      setStatusFilter('active')
      setPanelMode('document')
      resetViewerState()
    })
  }

  const selectRecord = (id: string) => {
    guard(() => {
      setRecordId(id)
      setExternalFile(null)
      setEditing(false)
      setEditorText('')
      resetViewerState()
    })
  }

  const toggleExpanded = (key: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleSource = (sourceId: string) => {
    const key = `source:${sourceId}`
    const willExpand = !expanded.has(key)
    toggleExpanded(key)
    if (willExpand && sourceFiles[sourceId] === undefined) {
      setSourceFiles((current) => ({ ...current, [sourceId]: { kind: 'loading' } }))
      void api.sourceTree(sourceId).then((result) => {
        setSourceFiles((current) => ({
          ...current,
          [sourceId]: result.ok
            ? { kind: 'ready', value: result.value.files }
            : {
                kind: 'error',
                message: t('memory.management.overview.sourceTreeFailed', {
                  reason: result.error,
                }),
              },
        }))
      })
    }
  }

  const openAdd = () => {
    setAddDraft(emptyDraft(selectedScope.scopeKind, draftTargets))
    setAdding(true)
    setAddNotice(null)
  }

  const saveNew = async () => {
    if (!addDraft || !draftReady(addDraft) || addBusy) return
    setAddBusy(true)
    setAddNotice(null)
    const result = await records.save(saveInputOf(addDraft))
    setAddBusy(false)
    if (!result.ok) {
      setAddNotice({
        sentences: [t('memory.records.changeFailed', { reason: result.error })],
        failed: true,
      })
      return
    }
    const value = result.value
    if (value.status === 'already_remembered') {
      setAddNotice({
        sentences: [
          t('memory.records.alreadyRemembered', { id: value.duplicateOf ?? value.record.id }),
          ...(value.warnings ?? []),
        ],
        failed: false,
      })
      return
    }
    const sentences: string[] = [
      value.status === 'pending_review' ? t('memory.records.sentForReview') : t('memory.saved'),
      ...(value.warnings ?? []),
    ]
    setActionNotice({ sentences, failed: false })
    setAddNotice(null)
    setAdding(false)
    setAddDraft(null)
    reload()
  }

  const startEdit = () => {
    if (document === null) return
    setEditing(true)
    setEditorText(document.markdown)
    setSaveError(null)
    setConflict(false)
    setSaveNotice(null)
  }

  const discardEdit = () => {
    setEditing(false)
    setEditorText('')
    setSaveError(null)
    setConflict(false)
  }

  const saveDocument = async () => {
    if (document === null || saveBusy) return
    setSaveBusy(true)
    setSaveError(null)
    setSaveNotice(null)
    const result = await api.documentSave({
      scopeKind: selectedScope.scopeKind,
      scopeRef: selectedScope.scopeRef,
      ...(selectedKind === null ? {} : { kind: selectedKind }),
      markdown: editorText,
      version: document.version,
    })
    setSaveBusy(false)
    if (!result.ok) {
      if (result.code === 'conflict') {
        setConflict(true)
        return
      }
      setSaveError(result.error)
      return
    }
    setConflict(false)
    setEditing(false)
    const sentences: string[] = [
      t('memory.management.overview.saved', {
        added: result.value.applied.added,
        updated: result.value.applied.updated,
        retired: result.value.applied.retired,
      }),
      ...result.value.warnings,
    ]
    setSaveNotice({ sentences, failed: false })
    reload()
  }

  const reloadConflict = () => {
    setConflict(false)
    setSaveError(null)
    setEditing(false)
    setEditorText('')
    reload()
  }

  const handleChanged = (notice: Notice) => {
    setActionNotice(notice)
    setRecordId(null)
    reload()
  }

  const searchResultOpenRecord = (id: string) => {
    selectRecord(id)
  }

  const compactItems = (() => {
    const items: { id: string; label: string; group?: string }[] = []
    items.push({
      id: scopeKey(globalOption.scopeKind, globalOption.scopeRef),
      label: globalOption.label,
    })
    const addScope = (option: ScopeOption, group: string) => {
      items.push({
        id: scopeKey(option.scopeKind, option.scopeRef),
        label: option.label,
        group,
      })
      for (const kind of MEMORY_KINDS) {
        if (option.byKind[kind] > 0) {
          items.push({
            id: selectionKey({ ...option, kind }),
            label: `${option.label} ${t(KIND_PLURAL_LABEL[kind])}`,
            group,
          })
        }
      }
    }
    for (const option of botOptions) addScope(option, t('memory.management.scope.bots'))
    for (const option of teamOptions) addScope(option, t('memory.management.scope.teams'))
    for (const option of projectOptions) addScope(option, t('memory.management.scope.projects'))
    for (const source of enabledSources) {
      const files = sourceFiles[source.id]
      if (!files || files.kind !== 'ready') continue
      for (const file of files.value) {
        items.push({
          id: `external:${source.id}:${file.path}`,
          label: `${source.label} ${file.path}`,
          group: t('memory.management.scope.external'),
        })
      }
    }
    if (
      externalFile !== null &&
      !items.some((item) => item.id === `external:${externalFile.sourceId}:${externalFile.path}`)
    ) {
      items.push({
        id: `external:${externalFile.sourceId}:${externalFile.path}`,
        label: `${externalFile.sourceLabel} ${externalFile.path}`,
        group: t('memory.management.scope.external'),
      })
    }
    return items
  })()
  const compactValue =
    externalFile !== null
      ? `external:${externalFile.sourceId}:${externalFile.path}`
      : selectionKey({ ...selectedScope, kind: selectedKind })
  const compactLabel = compactItems.find((item) => item.id === compactValue)?.label ?? scopeLabel

  const statusTabs: readonly { id: StatusFilter; label: MessageKey }[] = [
    { id: 'active', label: 'memory.management.overview.active' },
    { id: 'pending', label: 'memory.management.overview.pending' },
    { id: 'archived', label: 'memory.management.overview.archived' },
  ]

  const searching = searchInput.trim().length > 0
  return (
    <div className="memory-overview" data-memory-overview="true">
      <div className="memory-overview-header">
        <button
          type="button"
          className="icon-button"
          aria-label={t('common.back')}
          onClick={() => guard(onBack)}
        >
          <Icon name="chevronLeft" size={16} />
        </button>
        <h3 className="memory-overview-title">{t('memory.management.overview.title')}</h3>
        <div className="memory-filter-tabs" role="group" aria-label={t('memory.records.status')}>
          {statusTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className="memory-filter-tab"
              aria-pressed={statusFilter === tab.id}
              onClick={() =>
                guard(() => {
                  setStatusFilter(tab.id)
                  setExternalFile(null)
                  setRecordId(null)
                  setEditing(false)
                  setEditorText('')
                  setSaveError(null)
                  setConflict(false)
                  setSaveNotice(null)
                  setActionNotice(null)
                })
              }
            >
              {t(tab.label)}
            </button>
          ))}
        </div>
        <label className="memory-overview-search">
          <Icon name="search" size={14} />
          <input
            className="text-input"
            type="search"
            aria-label={t('memory.management.overview.search')}
            placeholder={t('memory.management.overview.searchPlaceholder')}
            value={searchInput}
            onChange={(event) => setSearchInput(event.currentTarget.value)}
          />
        </label>
        {!adding && (
          <button
            type="button"
            className="text-button memory-new-button"
            data-variant="primary"
            onClick={openAdd}
          >
            {t('memory.records.new')}
          </button>
        )}
      </div>

      {adding && addDraft && (
        <form
          className="settings-card memory-record-form memory-overview-form"
          onSubmit={(event) => {
            event.preventDefault()
            void saveNew()
          }}
        >
          <MemoryRecordFields draft={addDraft} onChange={setAddDraft} targets={draftTargets} />
          {addNotice !== null && (
            <p
              className="settings-card-note"
              data-tone={addNotice.failed ? 'danger' : undefined}
              role={addNotice.failed ? 'alert' : 'status'}
            >
              {addNotice.sentences.map((sentence, index) => (
                <span key={index}>{sentence}</span>
              ))}
            </p>
          )}
          <div className="memory-record-form-actions">
            <button
              type="button"
              className="text-button"
              disabled={addBusy}
              onClick={() => {
                setAdding(false)
                setAddDraft(null)
                setAddNotice(null)
              }}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="text-button"
              data-variant="primary"
              disabled={addBusy || !draftReady(addDraft)}
            >
              {t('memory.records.save')}
            </button>
          </div>
        </form>
      )}

      <div className="memory-overview-body">
        <aside className="memory-overview-tree-pane">
          <div className="memory-overview-tree-compact">
            <ChoiceMenu
              name={t('memory.management.overview.tree')}
              text={compactLabel}
              availability={{ ok: true }}
              items={compactItems}
              value={compactValue}
              align="start"
              side="bottom"
              onSelect={(id) => {
                if (id.startsWith('external:')) {
                  const rest = id.slice('external:'.length)
                  const split = rest.indexOf(':')
                  if (split <= 0) return
                  const sourceId = rest.slice(0, split)
                  const path = rest.slice(split + 1)
                  const source = sources.find((entry) => entry.id === sourceId)
                  if (!source) return
                  selectExternal({
                    sourceId,
                    sourceLabel: source.label,
                    deviceId: source.deviceId,
                    path,
                  })
                  return
                }
                const parts = id.split(':')
                if (parts[0] === 'scope' && parts[1] && parts[2]) {
                  const kind = parts[3] as MemoryKind | undefined
                  selectScope(
                    { scopeKind: parts[1] as MemoryScopeKind, scopeRef: parts[2] },
                    kind ?? null,
                  )
                }
              }}
            />
          </div>
          {searching ? (
            <div className="memory-search-results" aria-live="polite">
              {(searchState.kind === 'idle' || searchState.kind === 'loading') && (
                <p className="settings-card-note">{t('common.loading')}</p>
              )}
              {searchState.kind === 'error' && (
                <p className="settings-card-note" data-tone="danger" role="alert">
                  {searchState.message}
                </p>
              )}
              {searchState.kind === 'ready' && (
                <>
                  <p className="memory-search-group-label">
                    {t('memory.management.overview.searchMemories', {
                      count: searchState.value.records.length,
                    })}
                  </p>
                  {searchState.value.records.length === 0 ? (
                    <p className="settings-card-note">
                      {t('memory.management.overview.searchEmpty')}
                    </p>
                  ) : (
                    <ul className="memory-search-list">
                      {searchState.value.records.map((record) => (
                        <li key={record.id}>
                          <button
                            type="button"
                            className="memory-search-hit"
                            onClick={() => searchResultOpenRecord(record.id)}
                          >
                            <span className="memory-search-hit-summary">{record.summary}</span>
                            <span className="memory-record-meta">
                              <span>{t(RECORD_KIND_LABEL[record.kind])}</span>
                              <span>{t(RECORD_STATUS_LABEL[record.status])}</span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {searchState.value.external.length > 0 && (
                    <>
                      <p className="memory-search-group-label">
                        {t('memory.management.overview.searchExternal')}
                      </p>
                      <ul className="memory-search-list">
                        {searchState.value.external.map((hit) => (
                          <li key={hit.id}>
                            <button
                              type="button"
                              className="memory-search-hit"
                              onClick={() =>
                                selectExternal({
                                  sourceId: hit.sourceId,
                                  sourceLabel: hit.sourceLabel,
                                  deviceId:
                                    sources.find((source) => source.id === hit.sourceId)
                                      ?.deviceId ?? 'dev-primary',
                                  path: hit.relPath,
                                })
                              }
                            >
                              <span className="memory-search-hit-summary">{hit.heading}</span>
                              <span className="memory-record-meta">
                                <span>{hit.sourceLabel}</span>
                                <span>{hit.relPath}</span>
                                <span>{t('memory.management.overview.readOnly')}</span>
                              </span>
                              <span className="memory-search-hit-excerpt">{hit.excerpt}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="memory-tree">
              {treeState.kind === 'loading' && (
                <p className="settings-card-note">{t('common.loading')}</p>
              )}
              {treeState.kind === 'error' && (
                <p className="settings-card-note" data-tone="danger" role="alert">
                  {treeState.message}
                </p>
              )}
              {treeState.kind === 'ready' && (
                <>
                  <ScopeNode
                    option={globalOption}
                    expanded={expanded.has(scopeKey('global', globalOption.scopeRef))}
                    selectedScope={selectedScope}
                    selectedKind={selectedKind}
                    onToggle={() => toggleExpanded(scopeKey('global', globalOption.scopeRef))}
                    onSelect={(kind) =>
                      selectScope({ scopeKind: 'global', scopeRef: globalOption.scopeRef }, kind)
                    }
                  />
                  {[
                    {
                      groupKey: 'group:bots',
                      title: 'memory.management.scope.bots' as MessageKey,
                      options: botOptions,
                    },
                    {
                      groupKey: 'group:teams',
                      title: 'memory.management.scope.teams' as MessageKey,
                      options: teamOptions,
                    },
                    {
                      groupKey: 'group:projects',
                      title: 'memory.management.scope.projects' as MessageKey,
                      options: projectOptions,
                    },
                  ].map((group) =>
                    group.options.length === 0 ? null : (
                      <div key={group.groupKey} className="memory-tree-group">
                        <button
                          type="button"
                          className="memory-tree-group-toggle"
                          aria-expanded={expanded.has(group.groupKey)}
                          onClick={() => toggleExpanded(group.groupKey)}
                        >
                          <Icon
                            name={expanded.has(group.groupKey) ? 'chevronDown' : 'chevronRight'}
                            size={14}
                          />
                          <span>{t(group.title)}</span>
                        </button>
                        {expanded.has(group.groupKey) && (
                          <div className="memory-tree-group-body">
                            {group.options.map((option) => {
                              const key = scopeKey(option.scopeKind, option.scopeRef)
                              return (
                                <ScopeNode
                                  key={key}
                                  option={option}
                                  expanded={expanded.has(key)}
                                  selectedScope={selectedScope}
                                  selectedKind={selectedKind}
                                  onToggle={() => toggleExpanded(key)}
                                  onSelect={(kind) =>
                                    selectScope(
                                      {
                                        scopeKind: option.scopeKind,
                                        scopeRef: option.scopeRef,
                                      },
                                      kind,
                                    )
                                  }
                                />
                              )
                            })}
                          </div>
                        )}
                      </div>
                    ),
                  )}
                  {externalAvailable && (
                    <div className="memory-tree-group">
                      <button
                        type="button"
                        className="memory-tree-group-toggle"
                        aria-expanded={expanded.has('group:external')}
                        onClick={() => toggleExpanded('group:external')}
                      >
                        <Icon
                          name={expanded.has('group:external') ? 'chevronDown' : 'chevronRight'}
                          size={14}
                        />
                        <span>{t('memory.management.scope.external')}</span>
                      </button>
                      {expanded.has('group:external') && (
                        <div className="memory-tree-group-body">
                          {enabledSources.map((source) => {
                            const key = `source:${source.id}`
                            const open = expanded.has(key)
                            const files = sourceFiles[source.id]
                            return (
                              <div key={source.id} className="memory-tree-scope">
                                <div className="memory-tree-row">
                                  <button
                                    type="button"
                                    className="memory-tree-toggle"
                                    aria-expanded={open}
                                    aria-label={
                                      open
                                        ? t('memory.management.overview.collapse', {
                                            name: source.label,
                                          })
                                        : t('memory.management.overview.expand', {
                                            name: source.label,
                                          })
                                    }
                                    onClick={() => toggleSource(source.id)}
                                  >
                                    <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
                                  </button>
                                  <span className="memory-tree-node memory-tree-static">
                                    <span className="memory-tree-node-label">{source.label}</span>
                                    <span className="memory-tree-count">{source.fileCount}</span>
                                  </span>
                                </div>
                                {open && (
                                  <div className="memory-tree-kinds">
                                    {!files || files.kind === 'loading' ? (
                                      <p className="settings-card-note">{t('common.loading')}</p>
                                    ) : files.kind === 'error' ? (
                                      <p
                                        className="settings-card-note"
                                        data-tone="danger"
                                        role="alert"
                                      >
                                        {files.message}
                                      </p>
                                    ) : files.value.length === 0 ? (
                                      <p className="settings-card-note">
                                        {t('memory.management.overview.sourceTreeEmpty')}
                                      </p>
                                    ) : (
                                      files.value.map((file) => (
                                        <button
                                          key={file.path}
                                          type="button"
                                          className="memory-tree-kind memory-tree-file"
                                          aria-pressed={
                                            externalFile?.sourceId === source.id &&
                                            externalFile.path === file.path
                                          }
                                          onClick={() =>
                                            selectExternal({
                                              sourceId: source.id,
                                              sourceLabel: source.label,
                                              deviceId: source.deviceId,
                                              path: file.path,
                                            })
                                          }
                                        >
                                          <span>{file.path}</span>
                                        </button>
                                      ))
                                    )}
                                  </div>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </aside>

        <section className="memory-overview-viewer">
          {actionNotice !== null && (
            <p
              className="settings-card-note memory-overview-notice"
              data-tone={actionNotice.failed ? 'danger' : undefined}
              role={actionNotice.failed ? 'alert' : 'status'}
            >
              {actionNotice.sentences.map((sentence, index) => (
                <span key={index} className="memory-notice-part">
                  {sentence}
                </span>
              ))}
            </p>
          )}
          {recordId !== null ? (
            <>
              <div className="memory-overview-scope-head">
                <span className="memory-overview-scope-title">
                  {t('memory.management.overview.recordTitle')}
                </span>
                <button
                  type="button"
                  className="text-button"
                  data-size="sm"
                  onClick={() => setRecordId(null)}
                >
                  {t('memory.management.overview.backToTree')}
                </button>
              </div>
              <RecordDetailViewer
                key={recordId}
                records={records}
                recordId={recordId}
                targets={draftTargets}
                onChanged={handleChanged}
              />
            </>
          ) : externalFile !== null ? (
            <>
              <div className="memory-overview-scope-head">
                <span className="memory-overview-scope-title">{externalFile.sourceLabel}</span>
              </div>
              <p className="settings-card-note memory-readonly-notice">
                {t('memory.management.overview.readOnlyNotice', {
                  source: externalFile.sourceLabel,
                  device: deviceLabel(devices, externalFile.deviceId),
                })}
              </p>
              {externalState.kind === 'loading' && (
                <p className="settings-card-note">{t('common.loading')}</p>
              )}
              {externalState.kind === 'error' && (
                <p className="settings-card-note" data-tone="danger" role="alert">
                  {externalState.message}
                </p>
              )}
              {externalState.kind === 'ready' && (
                <>
                  <div className="memory-document-view memory-document-external">
                    <Markdown text={externalState.value.markdown} />
                  </div>
                  {externalState.value.truncated && (
                    <p className="settings-card-note">
                      {t('memory.management.overview.truncated')}
                    </p>
                  )}
                </>
              )}
            </>
          ) : statusFilter === 'pending' ? (
            <>
              <div className="memory-overview-scope-head">
                <span className="memory-overview-scope-title">
                  {scopeLabel}
                  {selectedKind !== null && (
                    <span className="memory-overview-scope-kind">
                      {t(KIND_PLURAL_LABEL[selectedKind])}
                    </span>
                  )}
                </span>
                <span className="memory-overview-scope-subtitle">
                  {t('memory.management.overview.pending')}
                </span>
              </div>
              <PendingListView
                records={records}
                scope={selectedScope}
                kind={selectedKind}
                reloadKey={reloadKey}
                onChanged={handleChanged}
              />
            </>
          ) : statusFilter === 'archived' ? (
            <>
              <div className="memory-overview-scope-head">
                <span className="memory-overview-scope-title">
                  {scopeLabel}
                  {selectedKind !== null && (
                    <span className="memory-overview-scope-kind">
                      {t(KIND_PLURAL_LABEL[selectedKind])}
                    </span>
                  )}
                </span>
                <span className="memory-overview-scope-subtitle">
                  {t('memory.management.overview.archived')}
                </span>
              </div>
              <ArchivedListView
                records={records}
                scope={selectedScope}
                kind={selectedKind}
                reloadKey={reloadKey}
                onChanged={handleChanged}
              />
            </>
          ) : panelMode === 'bot-files' && selectedScope.scopeKind === 'bot' ? (
            <>
              <div className="memory-overview-scope-head">
                <span className="memory-overview-scope-title">{scopeLabel}</span>
                <button
                  type="button"
                  className="text-button"
                  data-size="sm"
                  onClick={() => setPanelMode('document')}
                >
                  {t('memory.management.overview.backToDocument')}
                </button>
              </div>
              <BotMemoryFiles key={selectedScope.scopeRef} agentId={selectedScope.scopeRef} />
            </>
          ) : panelMode === 'team-panels' && selectedScope.scopeKind === 'team' ? (
            <>
              <div className="memory-overview-scope-head">
                <span className="memory-overview-scope-title">{scopeLabel}</span>
                <button
                  type="button"
                  className="text-button"
                  data-size="sm"
                  onClick={() => setPanelMode('document')}
                >
                  {t('memory.management.overview.backToDocument')}
                </button>
              </div>
              <TeamMemoryPanel
                key={`memory:${selectedScope.scopeRef}`}
                teamId={selectedScope.scopeRef}
                teamName={scopeLabel}
                variant="settings"
              />
              <TeamRoutingPanel
                key={`routing:${selectedScope.scopeRef}`}
                teamId={selectedScope.scopeRef}
                teamName={scopeLabel}
              />
            </>
          ) : (
            <>
              <div className="memory-overview-scope-head">
                <span className="memory-overview-scope-title">
                  {scopeLabel}
                  {selectedKind !== null && (
                    <span className="memory-overview-scope-kind">
                      {t(KIND_PLURAL_LABEL[selectedKind])}
                    </span>
                  )}
                </span>
                <div className="memory-overview-scope-actions">
                  {selectedScope.scopeKind === 'bot' && (
                    <button
                      type="button"
                      className="text-button"
                      data-size="sm"
                      onClick={() => setPanelMode('bot-files')}
                    >
                      {t('memory.management.overview.botMemoryFiles')}
                    </button>
                  )}
                  {selectedScope.scopeKind === 'team' && (
                    <button
                      type="button"
                      className="text-button"
                      data-size="sm"
                      onClick={() => setPanelMode('team-panels')}
                    >
                      {t('memory.management.overview.teamMemoryRouting')}
                    </button>
                  )}
                  {document !== null && document.counts.active > 0 && !editing && (
                    <button
                      type="button"
                      className="text-button"
                      data-size="sm"
                      onClick={startEdit}
                    >
                      {t('memory.records.edit')}
                    </button>
                  )}
                </div>
              </div>

              {saveNotice !== null && (
                <p
                  className="settings-card-note memory-overview-notice"
                  data-tone={saveNotice.failed ? 'danger' : undefined}
                  role={saveNotice.failed ? 'alert' : 'status'}
                >
                  {saveNotice.sentences.map((sentence, index) => (
                    <span key={index} className="memory-notice-part">
                      {sentence}
                    </span>
                  ))}
                </p>
              )}

              {documentState.kind === 'loading' && (
                <p className="settings-card-note">{t('common.loading')}</p>
              )}
              {documentState.kind === 'error' && (
                <p className="settings-card-note" data-tone="danger" role="alert">
                  {documentState.message}
                </p>
              )}
              {document !== null &&
                (editing ? (
                  <div className="memory-document-editor-wrap">
                    {conflict && (
                      <div className="memory-conflict-banner" role="alert">
                        <span className="memory-conflict-text">
                          {t('memory.management.overview.conflict')}
                        </span>
                        <button
                          type="button"
                          className="text-button"
                          data-size="sm"
                          onClick={reloadConflict}
                        >
                          {t('memory.management.overview.reload')}
                        </button>
                      </div>
                    )}
                    {saveError !== null && (
                      <p className="settings-card-note" data-tone="danger" role="alert">
                        {saveError}
                      </p>
                    )}
                    <textarea
                      className="text-input memory-document-editor"
                      aria-label={t('memory.management.overview.editorLabel')}
                      value={editorText}
                      spellCheck={false}
                      onChange={(event) => {
                        setEditorText(event.currentTarget.value)
                        setSaveError(null)
                      }}
                    />
                    <div className="memory-record-form-actions">
                      <button
                        type="button"
                        className="text-button"
                        disabled={saveBusy}
                        onClick={() => {
                          if (dirty) {
                            setUnsavedAction(() => discardEdit)
                          } else {
                            discardEdit()
                          }
                        }}
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="button"
                        className="text-button"
                        data-variant="primary"
                        disabled={saveBusy}
                        aria-busy={saveBusy || undefined}
                        onClick={() => void saveDocument()}
                      >
                        {saveBusy ? t('memory.management.overview.saving') : t('common.save')}
                      </button>
                    </div>
                  </div>
                ) : document.counts.active === 0 ? (
                  <div className="memory-overview-empty-state">
                    <p className="settings-card-note">{emptyStateText(t, 'active')}</p>
                    <button
                      type="button"
                      className="text-button"
                      data-variant="primary"
                      onClick={openAdd}
                    >
                      {t('memory.management.overview.addMemory')}
                    </button>
                  </div>
                ) : (
                  <div className="memory-document-view">
                    <Markdown text={document.markdown} />
                  </div>
                ))}
            </>
          )}
        </section>
      </div>

      {unsavedAction !== null && (
        <MemoryConfirmDialog
          title={t('memory.management.overview.discardTitle')}
          description={t('memory.management.overview.discardDescription')}
          confirmLabel={t('memory.management.overview.discard')}
          tone="danger"
          busy={false}
          onCancel={() => setUnsavedAction(null)}
          onConfirm={() => {
            const action = unsavedAction
            setUnsavedAction(null)
            setEditing(false)
            setEditorText('')
            setSaveError(null)
            setConflict(false)
            action()
          }}
        />
      )}
    </div>
  )
}
