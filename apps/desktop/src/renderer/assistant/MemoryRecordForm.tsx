import * as Switch from '@radix-ui/react-switch'
import {
  MEMORY_KINDS,
  MEMORY_RETENTIONS,
  MEMORY_SCOPE_KINDS,
  type MemoryKind,
  type MemoryRecord,
  type MemoryRetention,
  type MemoryScopeKind,
} from '@chaeyn/classify-protocol'
import type { MemoryCorrectInput, MemorySaveInput } from '../../shared/memoryRecords'
import { useT } from '../i18n'
import { ChoiceMenu } from './ChatControls'
import { RECORD_KIND_LABEL, RECORD_RETENTION_LABEL, RECORD_SCOPE_LABEL } from './memorySettingsText'

export type MemoryDraft = {
  readonly summary: string
  readonly kind: MemoryKind
  readonly scopeKind: MemoryScopeKind
  readonly scopeRef: string
  readonly subject: string
  readonly tags: string
  readonly detail: string
  readonly retention: MemoryRetention
  readonly expiresDays: string
  readonly pinned: boolean
}

export type MemoryTarget = { readonly id: string; readonly label: string }

export type MemoryDraftTargets = {
  readonly bots: readonly MemoryTarget[]
  readonly teams: readonly MemoryTarget[]
  readonly botId: string
  readonly teamId: string
  readonly projectRef: string
}

function defaultRefFor(scopeKind: MemoryScopeKind, targets: MemoryDraftTargets): string {
  switch (scopeKind) {
    case 'global':
      return ''
    case 'bot':
      return targets.botId || targets.bots[0]?.id || ''
    case 'team':
      return targets.teamId || targets.teams[0]?.id || ''
    case 'project':
      return targets.projectRef
  }
}

export function emptyDraft(scopeKind: MemoryScopeKind, targets: MemoryDraftTargets): MemoryDraft {
  return {
    summary: '',
    kind: 'fact',
    scopeKind,
    scopeRef: defaultRefFor(scopeKind, targets),
    subject: '',
    tags: '',
    detail: '',
    retention: 'durable',
    expiresDays: '7',
    pinned: false,
  }
}

export function draftFromRecord(record: MemoryRecord): MemoryDraft {
  return {
    summary: record.summary,
    kind: record.kind,
    scopeKind: record.scopeKind,
    scopeRef: record.scopeRef,
    subject: record.subject ?? '',
    tags: record.tags.join(', '),
    detail: record.detail ?? '',
    retention: record.retention,
    expiresDays: '7',
    pinned: record.pinned,
  }
}

export function parseTags(value: string): readonly string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const part of value.split(',')) {
    const tag = part.trim()
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    tags.push(tag)
  }
  return tags
}

export function parseExpiresDays(value: string): number | null {
  const trimmed = value.trim()
  if (!/^[1-7]$/.test(trimmed)) return null
  return Number(trimmed)
}

export function draftReady(draft: MemoryDraft): boolean {
  if (draft.summary.trim() === '') return false
  if (draft.retention === 'volatile' && parseExpiresDays(draft.expiresDays) === null) return false
  return draft.scopeKind === 'global' || draft.scopeRef.trim() !== ''
}

export function saveInputOf(draft: MemoryDraft): MemorySaveInput {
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

export function correctInputOf(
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

export function MemoryRecordFields({
  draft,
  onChange,
  targets,
}: {
  draft: MemoryDraft
  onChange(next: MemoryDraft): void
  targets: MemoryDraftTargets
}) {
  const t = useT()
  const scopeLabel = t(RECORD_SCOPE_LABEL[draft.scopeKind])
  const botTarget = targets.bots.find((bot) => bot.id === draft.scopeRef)
  const teamTarget = targets.teams.find((team) => team.id === draft.scopeRef)

  const changeScope = (next: MemoryScopeKind) => {
    onChange({
      ...draft,
      scopeKind: next,
      scopeRef: defaultRefFor(next, targets),
    })
  }

  return (
    <div className="memory-record-fields">
      <label className="memory-field memory-field-wide">
        <span className="memory-field-label">{t('memory.records.summary')}</span>
        <textarea
          className="text-input memory-record-summary"
          rows={2}
          maxLength={300}
          value={draft.summary}
          onChange={(event) => onChange({ ...draft, summary: event.target.value })}
        />
      </label>
      <div className="memory-field">
        <span className="memory-field-label">{t('memory.records.kind')}</span>
        <ChoiceMenu
          name={t('memory.records.kind')}
          text={t(RECORD_KIND_LABEL[draft.kind])}
          availability={{ ok: true }}
          items={MEMORY_KINDS.map((kind) => ({ id: kind, label: t(RECORD_KIND_LABEL[kind]) }))}
          value={draft.kind}
          align="start"
          side="bottom"
          onSelect={(value) => onChange({ ...draft, kind: value as MemoryKind })}
        />
      </div>
      <div className="memory-field">
        <span className="memory-field-label">{t('memory.retention')}</span>
        <ChoiceMenu
          name={t('memory.retention')}
          text={t(RECORD_RETENTION_LABEL[draft.retention])}
          availability={{ ok: true }}
          items={MEMORY_RETENTIONS.map((retention) => ({
            id: retention,
            label: t(RECORD_RETENTION_LABEL[retention]),
          }))}
          value={draft.retention}
          align="start"
          side="bottom"
          onSelect={(value) => onChange({ ...draft, retention: value as MemoryRetention })}
        />
      </div>
      {draft.retention === 'volatile' && (
        <label className="memory-field">
          <span className="memory-field-label">{t('memory.records.expiresDays')}</span>
          <input
            className="text-input"
            type="number"
            inputMode="numeric"
            min={1}
            max={7}
            step={1}
            value={draft.expiresDays}
            onChange={(event) => onChange({ ...draft, expiresDays: event.target.value })}
          />
        </label>
      )}
      <div className="memory-field">
        <span className="memory-field-label">{t('memory.records.scope')}</span>
        <ChoiceMenu
          name={t('memory.records.scope')}
          text={scopeLabel}
          availability={{ ok: true }}
          items={MEMORY_SCOPE_KINDS.map((scopeKind) => ({
            id: scopeKind,
            label: t(RECORD_SCOPE_LABEL[scopeKind]),
          }))}
          value={draft.scopeKind}
          align="start"
          side="bottom"
          onSelect={(value) => changeScope(value as MemoryScopeKind)}
        />
      </div>
      {draft.scopeKind === 'bot' && (
        <div className="memory-field">
          <span className="memory-field-label">{t('memory.records.scope.bot')}</span>
          <ChoiceMenu
            name={t('memory.records.scope.bot')}
            text={botTarget?.label ?? t('memory.records.pickBot')}
            availability={
              targets.bots.length > 0
                ? { ok: true }
                : { ok: false, reason: t('memory.records.noBots') }
            }
            items={targets.bots.map((bot) => ({ id: bot.id, label: bot.label }))}
            value={draft.scopeRef}
            align="start"
            side="bottom"
            onSelect={(value) => onChange({ ...draft, scopeRef: value })}
          />
        </div>
      )}
      {draft.scopeKind === 'team' && (
        <div className="memory-field">
          <span className="memory-field-label">{t('memory.records.scope.team')}</span>
          <ChoiceMenu
            name={t('memory.records.scope.team')}
            text={teamTarget?.label ?? t('memory.records.pickTeam')}
            availability={
              targets.teams.length > 0
                ? { ok: true }
                : { ok: false, reason: t('memory.records.noTeams') }
            }
            items={targets.teams.map((team) => ({ id: team.id, label: team.label }))}
            value={draft.scopeRef}
            align="start"
            side="bottom"
            onSelect={(value) => onChange({ ...draft, scopeRef: value })}
          />
        </div>
      )}
      {draft.scopeKind === 'project' && (
        <label className="memory-field">
          <span className="memory-field-label">{t('memory.records.scope.project')}</span>
          <input
            className="text-input"
            maxLength={128}
            placeholder={t('memory.records.projectRefPlaceholder')}
            value={draft.scopeRef}
            onChange={(event) => onChange({ ...draft, scopeRef: event.target.value })}
          />
        </label>
      )}
      <label className="memory-field">
        <span className="memory-field-label">{t('memory.records.subject')}</span>
        <input
          className="text-input"
          maxLength={48}
          value={draft.subject}
          onChange={(event) => onChange({ ...draft, subject: event.target.value })}
        />
      </label>
      <label className="memory-field">
        <span className="memory-field-label">{t('memory.records.tags')}</span>
        <input
          className="text-input"
          maxLength={512}
          placeholder={t('memory.records.tagsPlaceholder')}
          value={draft.tags}
          onChange={(event) => onChange({ ...draft, tags: event.target.value })}
        />
      </label>
      <label className="memory-field memory-field-wide">
        <span className="memory-field-label">{t('memory.records.detail')}</span>
        <textarea
          className="text-input memory-record-detail-input"
          rows={3}
          maxLength={4000}
          value={draft.detail}
          onChange={(event) => onChange({ ...draft, detail: event.target.value })}
        />
      </label>
      <div className="memory-field memory-field-wide memory-field-inline">
        <span className="memory-field-label">{t('memory.records.pinned')}</span>
        <Switch.Root
          className="switch"
          checked={draft.pinned}
          onCheckedChange={(pinned) => onChange({ ...draft, pinned })}
          aria-label={t('memory.records.pinned')}
        >
          <Switch.Thumb className="switch-thumb" />
        </Switch.Root>
      </div>
    </div>
  )
}
