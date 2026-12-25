import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  isMemoryRetireReason,
  MEMORY_RETIRE_REASONS,
  MEMORY_SCOPE_KINDS,
  type MemoryCorrectInput,
  type MemoryListQuery,
  type MemoryRecord,
  type MemoryRecordResult,
  type MemoryRecordSummary,
  type MemoryRecordsApi,
  type MemoryRecordsResult,
  type MemoryRetireReason,
  type MemoryScopeKind,
  type MemorySaveInput,
  type MemoryStatus,
  type MemoryStatusResult,
} from '../../shared/memoryRecords'
import { useT, type MessageKey } from '../i18n'
import { BotMemoryFiles } from './BotMemoryFiles'
import { ChoiceMenu } from './ChatControls'
import { useAssistantState } from './context'
import { Icon } from './icons'
import {
  MemoryRecordFields,
  draftFromRecord,
  draftReady,
  emptyDraft,
  parseExpiresDays,
  parseTags,
} from './MemoryRecordForm'
import type { MemoryDraft, MemoryDraftTargets, MemoryTarget } from './MemoryRecordForm'
import {
  RECORD_KIND_LABEL,
  RECORD_RETENTION_LABEL,
  RECORD_SCOPE_LABEL,
  RECORD_STATUS_LABEL,
  RETIRE_REASON_LABEL,
  formatRecordDate,
} from './memorySettingsText'
import { selectCurrentAgent } from './store'
import { loadBotTeams, subscribeBotTeams } from './teams'
import { TeamMemoryPanel } from './TeamMemoryPanel'
import { TeamRoutingPanel } from './TeamRoutingPanel'
import './memory-records.css'

const PAGE_SIZE = 50

type Notice = { readonly sentences: readonly string[]; readonly failed: boolean }

type ListState =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready'
      readonly records: readonly MemoryRecordSummary[]
      readonly nextCursor: string | undefined
      readonly hasMore: boolean
    }
  | { readonly kind: 'error'; readonly message: string }

type DetailState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'ready'; readonly record: MemoryRecord }
  | { readonly kind: 'error'; readonly id: string; readonly message: string }

type Scope = { readonly kind: MemoryScopeKind; readonly ref: string }

type FilterItem<T extends string> = {
  readonly id: T
  readonly label: string
  readonly badge?: number
}

function FilterTabs<T extends string>({
  label,
  value,
  items,
  onValueChange,
}: {
  label: string
  value: T
  items: readonly FilterItem<T>[]
  onValueChange(value: T): void
}) {
  return (
    <div className="memory-filter-tabs" role="group" aria-label={label}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="memory-filter-tab"
          aria-pressed={value === item.id}
          onClick={() => onValueChange(item.id)}
        >
          <span>{item.label}</span>
          {item.badge !== undefined && item.badge > 0 && (
            <span className="count-badge memory-filter-count">{item.badge}</span>
          )}
        </button>
      ))}
    </div>
  )
}

function saveInputOf(draft: MemoryDraft): MemorySaveInput {
  const expiresDays = draft.retention === 'volatile' ? parseExpiresDays(draft.expiresDays) : null
  const input = {
    summary: draft.summary.trim(),
    kind: draft.kind,
    retention: draft.retention,
    pinned: draft.pinned,
    scopeKind: draft.scopeKind,
    ...(draft.scopeKind === 'global' ? {} : { scopeRef: draft.scopeRef }),
    ...(draft.subject.trim() === '' ? {} : { subject: draft.subject.trim() }),
    ...(draft.detail.trim() === '' ? {} : { detail: draft.detail }),
    ...(expiresDays === null ? {} : { expiresDays }),
  }
  const tags = parseTags(draft.tags)
  return tags.length > 0 ? { ...input, tags } : input
}

function correctInputOf(
  id: string,
  draft: MemoryDraft,
  original: MemoryRecord,
): MemoryCorrectInput {
  const input: {
    id: string
    summary: string
    kind: MemoryDraft['kind']
    retention: MemoryDraft['retention']
    tags: readonly string[]
    pinned: boolean
    scopeKind?: MemoryScopeKind
    scopeRef?: string
    subject?: string
    detail?: string
  } = {
    id,
    summary: draft.summary.trim(),
    kind: draft.kind,
    retention: draft.retention,
    tags: parseTags(draft.tags),
    pinned: draft.pinned,
  }
  if (draft.scopeKind !== original.scopeKind || draft.scopeRef !== original.scopeRef) {
    input.scopeKind = draft.scopeKind
    if (draft.scopeKind !== 'global') input.scopeRef = draft.scopeRef
  }
  const subject = draft.subject.trim()
  if (subject !== (original.subject ?? '')) input.subject = subject
  if (draft.detail.trim() !== (original.detail ?? '').trim()) {
    input.detail = draft.detail.trim() === '' ? '' : draft.detail
  }
  return input
}

export function MemoryRecordsSettings({
  api,
  initialAgentId,
  onOutdated,
}: {
  api: MemoryRecordsApi
  initialAgentId?: string | undefined
  onOutdated(): void
}) {
  const t = useT()
  const state = useAssistantState()
  const agents = state.index.agents
  const currentAgentId = selectCurrentAgent(state)?.id
  const teams = useSyncExternalStore(subscribeBotTeams, loadBotTeams, loadBotTeams)

  const [scopeKind, setScopeKind] = useState<MemoryScopeKind>(() =>
    (initialAgentId ?? currentAgentId) ? 'bot' : 'global',
  )
  const [botChoice, setBotChoice] = useState<string | null>(null)
  const [teamChoice, setTeamChoice] = useState<string | null>(null)
  const [projectChoice, setProjectChoice] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<MemoryStatus>('active')
  const [status, setStatus] = useState<MemoryStatusResult | null>(null)
  const [loadedList, setLoadedList] = useState<{
    readonly key: string
    readonly state: ListState
  } | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<DetailState>({ kind: 'idle' })
  const [adding, setAdding] = useState(false)
  const [addDraft, setAddDraft] = useState<MemoryDraft | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState<MemoryDraft | null>(null)
  const [editOriginal, setEditOriginal] = useState<MemoryRecord | null>(null)
  const [editLoading, setEditLoading] = useState(false)
  const [retiringId, setRetiringId] = useState<string | null>(null)
  const [retireReason, setRetireReason] = useState<MemoryRetireReason>('no_longer_true')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const editSeq = useRef(0)

  const botOptions = useMemo<readonly MemoryTarget[]>(
    () => agents.map((agent) => ({ id: agent.id, label: agent.name })),
    [agents],
  )
  const teamOptions = useMemo<readonly MemoryTarget[]>(
    () => teams.map((team) => ({ id: team.id, label: team.name })),
    [teams],
  )
  const preferredBot = botChoice ?? initialAgentId ?? currentAgentId ?? null
  const botTarget = useMemo(
    () =>
      agents.find((agent) => agent.id === preferredBot) ??
      agents.find((agent) => agent.id === currentAgentId) ??
      agents[0] ??
      null,
    [agents, preferredBot, currentAgentId],
  )
  const teamTarget = teams.find((team) => team.id === teamChoice) ?? teams[0] ?? null

  const projectRefs = useMemo(() => {
    if (!status) return []
    const seen = new Set<string>()
    const refs: string[] = []
    for (const scope of status.byScope) {
      if (scope.scopeKind !== 'project' || seen.has(scope.scopeRef)) continue
      seen.add(scope.scopeRef)
      refs.push(scope.scopeRef)
    }
    return refs
  }, [status])
  const projectRef =
    projectChoice !== null && projectRefs.includes(projectChoice)
      ? projectChoice
      : (projectRefs[0] ?? '')

  const draftTargets = useMemo<MemoryDraftTargets>(
    () => ({
      bots: botOptions,
      teams: teamOptions,
      botId: botTarget?.id ?? '',
      teamId: teamTarget?.id ?? '',
      projectRef,
    }),
    [botOptions, teamOptions, botTarget?.id, teamTarget?.id, projectRef],
  )

  const activeScope = useMemo<Scope | null>(() => {
    switch (scopeKind) {
      case 'global':
        return { kind: 'global', ref: 'default' }
      case 'bot':
        return botTarget ? { kind: 'bot', ref: botTarget.id } : null
      case 'team':
        return teamTarget ? { kind: 'team', ref: teamTarget.id } : null
      case 'project':
        return projectRef === '' ? null : { kind: 'project', ref: projectRef }
    }
  }, [scopeKind, botTarget, teamTarget, projectRef])
  const activeKind = activeScope?.kind ?? null
  const activeRef = activeScope?.ref ?? null
  const listKey = `${activeKind ?? 'none'}:${activeRef ?? ''}:${statusFilter}:${String(reloadKey)}`
  const list: ListState =
    activeKind === null || activeRef === null
      ? { kind: 'ready', records: [], nextCursor: undefined, hasMore: false }
      : loadedList?.key === listKey
        ? loadedList.state
        : { kind: 'loading' }

  useEffect(() => {
    let cancelled = false
    void api.status().then((result) => {
      if (cancelled) return
      if (!result.ok) {
        if (result.code === 'outdated') onOutdated()
        return
      }
      setStatus(result.value)
    })
    return () => {
      cancelled = true
    }
  }, [api, onOutdated, reloadKey])

  useEffect(() => {
    if (activeKind === null || activeRef === null) return
    let cancelled = false
    const key = listKey
    const query: MemoryListQuery = {
      status: statusFilter,
      limit: PAGE_SIZE,
      ...(activeKind === 'global'
        ? { scopeKind: 'global' }
        : { scopeKind: activeKind, scopeRef: activeRef }),
    }
    void api.list(query).then((result) => {
      if (cancelled) return
      if (!result.ok) {
        if (result.code === 'outdated') {
          onOutdated()
          return
        }
        setLoadedList({
          key,
          state: {
            kind: 'error',
            message: t('memory.records.loadFailed', { reason: result.error }),
          },
        })
        return
      }
      setLoadedList({
        key,
        state: {
          kind: 'ready',
          records: result.value.records,
          nextCursor: result.value.nextCursor ?? undefined,
          hasMore: result.value.hasMore,
        },
      })
    })
    return () => {
      cancelled = true
    }
  }, [api, activeKind, activeRef, statusFilter, listKey, onOutdated, t])

  const selectedRecord =
    selectedId !== null && list.kind === 'ready'
      ? (list.records.find((record) => record.id === selectedId) ?? null)
      : null
  const selectedHasDetail = selectedRecord?.hasDetail ?? false

  useEffect(() => {
    if (selectedId === null || !selectedHasDetail) return
    let cancelled = false
    const id = selectedId
    void api.read(id).then((result) => {
      if (cancelled) return
      if (!result.ok) {
        if (result.code === 'outdated') {
          onOutdated()
          return
        }
        setDetail({
          kind: 'error',
          id,
          message: t('memory.records.detailFailed', { reason: result.error }),
        })
        return
      }
      setDetail({ kind: 'ready', record: result.value.record })
    })
    return () => {
      cancelled = true
    }
  }, [api, selectedId, selectedHasDetail, onOutdated, t])

  const reload = () => setReloadKey((key) => key + 1)

  const loadMore = async () => {
    if (
      list.kind !== 'ready' ||
      !list.hasMore ||
      list.nextCursor === undefined ||
      activeKind === null ||
      activeRef === null ||
      loadingMore
    ) {
      return
    }
    setLoadingMore(true)
    const key = listKey
    const result = await api.list({
      status: statusFilter,
      limit: PAGE_SIZE,
      cursor: list.nextCursor,
      ...(activeKind === 'global'
        ? { scopeKind: 'global' }
        : { scopeKind: activeKind, scopeRef: activeRef }),
    })
    setLoadingMore(false)
    if (!result.ok) {
      if (result.code === 'outdated') {
        onOutdated()
        return
      }
      setNotice({
        sentences: [t('memory.records.loadFailed', { reason: result.error })],
        failed: true,
      })
      return
    }
    const known = new Set(list.records.map((record) => record.id))
    setLoadedList({
      key,
      state: {
        kind: 'ready',
        records: [
          ...list.records,
          ...result.value.records.filter((record) => !known.has(record.id)),
        ],
        nextCursor: result.value.nextCursor ?? undefined,
        hasMore: result.value.hasMore,
      },
    })
  }

  const resetTransient = () => {
    editSeq.current += 1
    setSelectedId(null)
    setDetail({ kind: 'idle' })
    setAdding(false)
    setAddDraft(null)
    setEditingId(null)
    setEditDraft(null)
    setEditOriginal(null)
    setEditLoading(false)
    setRetiringId(null)
    setLoadingMore(false)
    setNotice(null)
  }

  const failChange = (error: string) => {
    setNotice({ sentences: [t('memory.records.changeFailed', { reason: error })], failed: true })
  }

  const clearDetailState = () => {
    editSeq.current += 1
    setSelectedId(null)
    setDetail({ kind: 'idle' })
    setEditingId(null)
    setEditDraft(null)
    setEditOriginal(null)
    setEditLoading(false)
    setRetiringId(null)
  }

  const runRecordAction = async (
    work: () => Promise<MemoryRecordsResult<MemoryRecordResult>>,
    successKey: MessageKey,
  ) => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    const result = await work()
    setBusy(false)
    if (!result.ok) {
      if (result.code === 'outdated') {
        onOutdated()
        return
      }
      failChange(result.error)
      return
    }
    clearDetailState()
    setNotice({ sentences: [t(successKey)], failed: false })
    reload()
  }

  const openAdd = () => {
    clearDetailState()
    setNotice(null)
    setAddDraft(emptyDraft(scopeKind, draftTargets))
    setAdding(true)
  }

  const closeAdd = () => {
    setAdding(false)
    setAddDraft(null)
  }

  const saveNew = async () => {
    if (!addDraft || !draftReady(addDraft) || busy) return
    setBusy(true)
    setNotice(null)
    const result = await api.save(saveInputOf(addDraft))
    setBusy(false)
    if (!result.ok) {
      if (result.code === 'outdated') {
        onOutdated()
        return
      }
      failChange(result.error)
      return
    }
    const value = result.value
    if (value.status === 'already_remembered') {
      const id = value.duplicateOf ?? value.record.id
      setNotice({
        sentences: [t('memory.records.alreadyRemembered', { id }), ...(value.warnings ?? [])],
        failed: false,
      })
      return
    }
    const sentences: string[] = [
      value.status === 'pending_review' ? t('memory.records.sentForReview') : t('memory.saved'),
      ...(value.warnings ?? []),
    ]
    if (value.subjectHeldBy) {
      sentences.push(t('memory.records.subjectHeldBy', { id: value.subjectHeldBy }))
    }
    if (value.similarRecordId) {
      sentences.push(t('memory.records.similar', { id: value.similarRecordId }))
    }
    setNotice({ sentences, failed: false })
    setAdding(false)
    setAddDraft(null)
    reload()
  }

  const toggleRecord = (id: string) => {
    editSeq.current += 1
    setDetail({ kind: 'idle' })
    setEditingId(null)
    setEditDraft(null)
    setEditOriginal(null)
    setEditLoading(false)
    setRetiringId(null)
    setSelectedId((current) => (current === id ? null : id))
  }

  const startEdit = async (record: MemoryRecordSummary) => {
    if (busy) return
    const seq = ++editSeq.current
    setRetiringId(null)
    setEditingId(record.id)
    setEditDraft(null)
    setEditOriginal(null)
    setEditLoading(true)
    setNotice(null)
    const result = await api.read(record.id)
    if (seq !== editSeq.current) return
    setEditLoading(false)
    if (!result.ok) {
      if (result.code === 'outdated') {
        onOutdated()
        return
      }
      setEditingId(null)
      setNotice({
        sentences: [t('memory.records.detailFailed', { reason: result.error })],
        failed: true,
      })
      return
    }
    setEditOriginal(result.value.record)
    setEditDraft(draftFromRecord(result.value.record))
  }

  const cancelEdit = () => {
    editSeq.current += 1
    setEditingId(null)
    setEditDraft(null)
    setEditOriginal(null)
    setEditLoading(false)
  }

  const saveEdit = async () => {
    if (!editingId || !editDraft || !editOriginal || !draftReady(editDraft) || busy) return
    setBusy(true)
    setNotice(null)
    const result = await api.correct(correctInputOf(editingId, editDraft, editOriginal))
    setBusy(false)
    if (!result.ok) {
      if (result.code === 'outdated') {
        onOutdated()
        return
      }
      failChange(result.error)
      return
    }
    clearDetailState()
    setNotice({
      sentences: [t('memory.records.corrected'), ...(result.value.warnings ?? [])],
      failed: false,
    })
    reload()
  }

  const startRetire = (id: string) => {
    editSeq.current += 1
    setEditingId(null)
    setEditDraft(null)
    setEditOriginal(null)
    setEditLoading(false)
    setRetireReason('no_longer_true')
    setRetiringId(id)
  }

  const confirmRetire = () => {
    if (retiringId === null) return
    const id = retiringId
    void runRecordAction(() => api.retire(id, retireReason), 'memory.records.retired')
  }

  const reasonText = (reason: string): string =>
    isMemoryRetireReason(reason) ? t(RETIRE_REASON_LABEL[reason]) : reason

  const scopeTargetOf = (record: MemoryRecordSummary): string => {
    if (record.scopeKind === 'bot') {
      return agents.find((agent) => agent.id === record.scopeRef)?.name ?? record.scopeRef
    }
    if (record.scopeKind === 'team') {
      return teams.find((team) => team.id === record.scopeRef)?.name ?? record.scopeRef
    }
    return record.scopeRef
  }

  const emptyText = (): string => {
    if (activeScope === null) {
      if (scopeKind === 'bot') return t('memory.records.noBots')
      if (scopeKind === 'team') return t('memory.records.noTeams')
      return t('memory.records.noProject')
    }
    switch (statusFilter) {
      case 'active':
        return t('memory.records.empty.active')
      case 'pending_review':
        return t('memory.records.empty.pending')
      case 'superseded':
        return t('memory.records.empty.superseded')
      case 'retired':
        return t('memory.records.empty.retired')
      case 'expired':
        return t('memory.records.empty.expired')
    }
  }

  const pendingCount = status?.pendingReview ?? 0
  const scopeItems: readonly FilterItem<MemoryScopeKind>[] = MEMORY_SCOPE_KINDS.map((kind) => ({
    id: kind,
    label: t(RECORD_SCOPE_LABEL[kind]),
  }))
  const statusItems: FilterItem<MemoryStatus>[] = [
    { id: 'active', label: t('memory.records.status.active') },
    {
      id: 'pending_review',
      label: t('memory.records.status.pending'),
      ...(pendingCount > 0 ? { badge: pendingCount } : {}),
    },
    { id: 'superseded', label: t('memory.records.status.superseded') },
    { id: 'retired', label: t('memory.records.status.retired') },
  ]
  if ((status?.byStatus.expired ?? 0) > 0 || statusFilter === 'expired') {
    statusItems.push({ id: 'expired', label: t('memory.records.status.expired') })
  }
  const showNewButton = !adding && editingId === null && retiringId === null

  const detailFor = (recordId: string): DetailState => {
    if (detail.kind === 'ready') return detail.record.id === recordId ? detail : { kind: 'idle' }
    if (detail.kind === 'error') return detail.id === recordId ? detail : { kind: 'idle' }
    return detail
  }

  return (
    <section className="memory-settings memory-records" aria-label={t('memory.title')}>
      <div className="memory-records-toolbar">
        <div className="memory-records-toolbar-row">
          <FilterTabs<MemoryScopeKind>
            label={t('memory.records.scope')}
            value={scopeKind}
            items={scopeItems}
            onValueChange={(next) => {
              setScopeKind(next)
              setProjectChoice(null)
              resetTransient()
            }}
          />
          <div className="memory-records-target">
            {scopeKind === 'bot' && (
              <ChoiceMenu
                name={t('memory.records.scope.bot')}
                text={botTarget?.name ?? t('memory.records.pickBot')}
                availability={
                  agents.length > 0
                    ? { ok: true }
                    : { ok: false, reason: t('memory.records.noBots') }
                }
                items={agents.map((agent) => ({ id: agent.id, label: agent.name }))}
                value={botTarget?.id ?? ''}
                align="start"
                side="bottom"
                onSelect={(value) => {
                  setBotChoice(value)
                  resetTransient()
                }}
              />
            )}
            {scopeKind === 'team' && (
              <ChoiceMenu
                name={t('memory.records.scope.team')}
                text={teamTarget?.name ?? t('memory.records.pickTeam')}
                availability={
                  teams.length > 0
                    ? { ok: true }
                    : { ok: false, reason: t('memory.records.noTeams') }
                }
                items={teams.map((team) => ({ id: team.id, label: team.name }))}
                value={teamTarget?.id ?? ''}
                align="start"
                side="bottom"
                onSelect={(value) => {
                  setTeamChoice(value)
                  resetTransient()
                }}
              />
            )}
            {scopeKind === 'project' && (
              <ChoiceMenu
                name={t('memory.records.scope.project')}
                text={projectRef || t('memory.records.pickProject')}
                availability={
                  projectRefs.length > 0
                    ? { ok: true }
                    : { ok: false, reason: t('memory.records.noProject') }
                }
                items={projectRefs.map((ref) => ({ id: ref, label: ref }))}
                value={projectRef}
                align="start"
                side="bottom"
                onSelect={(value) => {
                  setProjectChoice(value)
                  resetTransient()
                }}
              />
            )}
          </div>
        </div>
        <div className="memory-records-toolbar-row memory-records-status-row">
          <FilterTabs<MemoryStatus>
            label={t('memory.records.status')}
            value={statusFilter}
            items={statusItems}
            onValueChange={(next) => {
              setStatusFilter(next)
              resetTransient()
            }}
          />
          {showNewButton && (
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
      </div>

      {adding && addDraft && (
        <form
          className="settings-card memory-record-form"
          onSubmit={(event) => {
            event.preventDefault()
            void saveNew()
          }}
        >
          <MemoryRecordFields draft={addDraft} onChange={setAddDraft} targets={draftTargets} />
          <div className="memory-record-form-actions">
            <button type="button" className="text-button" disabled={busy} onClick={closeAdd}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="text-button"
              data-variant="primary"
              disabled={busy || !draftReady(addDraft)}
            >
              {t('memory.records.save')}
            </button>
          </div>
        </form>
      )}

      <div className="settings-card memory-records-card">
        {notice && (
          <p
            className="settings-card-note memory-records-notice"
            data-tone={notice.failed ? 'danger' : undefined}
            role={notice.failed ? 'alert' : 'status'}
          >
            {notice.sentences.map((sentence, index) => (
              <span key={index} className="memory-notice-part">
                {sentence}
              </span>
            ))}
          </p>
        )}
        {list.kind === 'loading' && <p className="settings-card-note">{t('common.loading')}</p>}
        {list.kind === 'error' && (
          <p className="settings-card-note" data-tone="danger" role="alert">
            {list.message}
          </p>
        )}
        {list.kind === 'ready' && list.records.length === 0 && (
          <p className="settings-card-note memory-record-empty">{emptyText()}</p>
        )}
        {list.kind === 'ready' && list.records.length > 0 && (
          <ul className="memory-record-list">
            {list.records.map((record) => {
              const open = selectedId === record.id
              const panelId = `memory-record-detail-${record.id}`
              const isEditing = open && editingId === record.id
              const isRetiring = open && retiringId === record.id
              const rowDetail = open ? detailFor(record.id) : { kind: 'idle' as const }
              return (
                <li key={record.id} className="memory-record-row" data-open={open || undefined}>
                  <div className="memory-record-line">
                    <button
                      type="button"
                      className="memory-record-open"
                      aria-expanded={open}
                      aria-controls={panelId}
                      onClick={() => toggleRecord(record.id)}
                    >
                      <span className="memory-record-body">
                        <span className="memory-record-summary">{record.summary}</span>
                        <span className="memory-record-meta">
                          <span>{t(RECORD_KIND_LABEL[record.kind])}</span>
                          <span>{t(RECORD_SCOPE_LABEL[record.scopeKind])}</span>
                          <span>{t(RECORD_STATUS_LABEL[record.status])}</span>
                          {record.pinned && <span>{t('memory.records.pinned')}</span>}
                          {record.subject !== null && (
                            <span className="memory-record-subject">{record.subject}</span>
                          )}
                          {record.tags.map((tag) => (
                            <span key={tag} className="memory-record-tag">{`#${tag}`}</span>
                          ))}
                          <span>
                            {t('memory.records.updatedAt', {
                              date: formatRecordDate(record.updatedAt),
                            })}
                          </span>
                        </span>
                      </span>
                      <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} />
                    </button>
                    {record.status === 'pending_review' && (
                      <div className="memory-record-row-actions">
                        <button
                          type="button"
                          className="text-button"
                          disabled={busy}
                          onClick={() =>
                            void runRecordAction(
                              () => api.approve(record.id),
                              'memory.records.approved',
                            )
                          }
                        >
                          {t('memory.records.approve')}
                        </button>
                        <button
                          type="button"
                          className="text-button"
                          disabled={busy}
                          onClick={() =>
                            void runRecordAction(
                              () => api.reject(record.id),
                              'memory.records.rejected',
                            )
                          }
                        >
                          {t('memory.records.reject')}
                        </button>
                      </div>
                    )}
                  </div>
                  {open && (
                    <div className="memory-record-detail" id={panelId}>
                      <dl className="memory-record-facts">
                        <dt>{t('memory.records.scope')}</dt>
                        <dd>
                          <span>{t(RECORD_SCOPE_LABEL[record.scopeKind])}</span>
                          {record.scopeKind !== 'global' && (
                            <span className="memory-record-scope-ref">
                              {record.scopeKind === 'project' ? (
                                <code>{scopeTargetOf(record)}</code>
                              ) : (
                                scopeTargetOf(record)
                              )}
                            </span>
                          )}
                        </dd>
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
                        <dt>{t('memory.records.updated')}</dt>
                        <dd>{formatRecordDate(record.updatedAt, true)}</dd>
                        <dt>{t('memory.records.created')}</dt>
                        <dd>{formatRecordDate(record.createdAt, true)}</dd>
                        {record.expiresAt !== null && (
                          <>
                            <dt>{t('memory.records.expires')}</dt>
                            <dd>{formatRecordDate(record.expiresAt, true)}</dd>
                          </>
                        )}
                        {record.reviewDueAt !== null && (
                          <>
                            <dt>{t('memory.records.reviewDue')}</dt>
                            <dd>{formatRecordDate(record.reviewDueAt, true)}</dd>
                          </>
                        )}
                        {record.supersededBy !== null && (
                          <>
                            <dt>{t('memory.records.replacedBy')}</dt>
                            <dd>
                              <code>{record.supersededBy}</code>
                            </dd>
                          </>
                        )}
                        {record.retireReason !== null && (
                          <>
                            <dt>{t('memory.records.reason')}</dt>
                            <dd>{reasonText(record.retireReason)}</dd>
                          </>
                        )}
                      </dl>
                      {record.hasDetail && (
                        <div className="memory-record-detail-block">
                          <h5 className="memory-record-detail-label">
                            {t('memory.records.detail')}
                          </h5>
                          {rowDetail.kind === 'idle' && (
                            <p className="memory-record-detail-note">{t('common.loading')}</p>
                          )}
                          {rowDetail.kind === 'error' && (
                            <p
                              className="memory-record-detail-note"
                              data-tone="danger"
                              role="alert"
                            >
                              {rowDetail.message}
                            </p>
                          )}
                          {rowDetail.kind === 'ready' && rowDetail.record.detail !== null && (
                            <p className="memory-record-detail-text">{rowDetail.record.detail}</p>
                          )}
                        </div>
                      )}
                      {isEditing &&
                        (editLoading || editDraft === null || editOriginal === null ? (
                          <p className="memory-record-detail-note">{t('common.loading')}</p>
                        ) : (
                          <form
                            className="memory-record-edit"
                            onSubmit={(event) => {
                              event.preventDefault()
                              void saveEdit()
                            }}
                          >
                            <MemoryRecordFields
                              draft={editDraft}
                              onChange={setEditDraft}
                              targets={draftTargets}
                            />
                            <div className="memory-record-form-actions">
                              <button
                                type="button"
                                className="text-button"
                                disabled={busy}
                                onClick={cancelEdit}
                              >
                                {t('common.cancel')}
                              </button>
                              <button
                                type="submit"
                                className="text-button"
                                data-variant="primary"
                                disabled={busy || !draftReady(editDraft)}
                              >
                                {t('memory.records.saveChanges')}
                              </button>
                            </div>
                          </form>
                        ))}
                      {isRetiring && (
                        <form
                          className="memory-record-retire"
                          onSubmit={(event) => {
                            event.preventDefault()
                            confirmRetire()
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
                              onClick={() => setRetiringId(null)}
                            >
                              {t('common.cancel')}
                            </button>
                            <button
                              type="submit"
                              className="text-button"
                              data-variant="primary"
                              disabled={busy}
                            >
                              {t('memory.records.retire')}
                            </button>
                          </div>
                        </form>
                      )}
                      {!isEditing && !isRetiring && (
                        <div className="memory-record-actions">
                          {(record.status === 'active' || record.status === 'pending_review') && (
                            <button
                              type="button"
                              className="text-button"
                              disabled={busy}
                              onClick={() => void startEdit(record)}
                            >
                              {t('memory.records.edit')}
                            </button>
                          )}
                          {record.status === 'active' && (
                            <button
                              type="button"
                              className="text-button"
                              disabled={busy}
                              onClick={() => startRetire(record.id)}
                            >
                              {t('memory.records.retire')}
                            </button>
                          )}
                          {(record.status === 'retired' || record.status === 'expired') && (
                            <button
                              type="button"
                              className="text-button"
                              disabled={busy}
                              onClick={() =>
                                void runRecordAction(
                                  () => api.restore(record.id),
                                  'memory.records.restored',
                                )
                              }
                            >
                              {t('memory.records.restore')}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {list.kind === 'ready' && list.hasMore && activeScope !== null && (
          <div className="memory-record-more">
            <button
              type="button"
              className="text-button"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {t('memory.records.showMore')}
            </button>
          </div>
        )}
      </div>

      {scopeKind === 'bot' && botTarget && (
        <BotMemoryFiles key={`files:${botTarget.id}`} agentId={botTarget.id} />
      )}
      {scopeKind === 'team' && teamTarget && (
        <>
          <TeamMemoryPanel
            key={`memory:${teamTarget.id}`}
            teamId={teamTarget.id}
            teamName={teamTarget.name}
            variant="settings"
          />
          <TeamRoutingPanel
            key={`routing:${teamTarget.id}`}
            teamId={teamTarget.id}
            teamName={teamTarget.name}
          />
        </>
      )}
    </section>
  )
}
