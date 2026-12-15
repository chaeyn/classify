import { useState, type FormEvent } from 'react'
import { PERSON_NAME_MAX, parsePersonName } from '../../shared/server-settings'
import { useT } from '../i18n'
import { useLocalAccountName, usePersonName, type PersonName } from './usePersonName'

function PersonNameForm({
  person,
  initial,
  label,
  placeholder,
  submitLabel,
  onSaved,
}: {
  person: Extract<PersonName, { kind: 'ready' }>
  initial: string
  label: string
  placeholder?: string
  submitLabel: string
  onSaved?(): void
}) {
  const t = useT()
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const trimmed = draft.trim()
  const parsed = trimmed === '' ? null : parsePersonName(trimmed)
  const invalid = trimmed !== '' && parsed === null
  const changed = parsed !== person.name
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving || invalid || !changed) return
    setSaving(true)
    const ok = await person.save(parsed)
    setSaving(false)
    if (ok) onSaved?.()
  }
  return (
    <form className="inline-controls" onSubmit={(event) => void submit(event)}>
      <input
        className="text-input"
        aria-label={label}
        aria-invalid={invalid}
        maxLength={PERSON_NAME_MAX}
        autoComplete="off"
        placeholder={placeholder}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button
        type="submit"
        className="text-button"
        disabled={saving || invalid || !changed}
        data-variant="primary"
      >
        {saving ? t('common.saving') : submitLabel}
      </button>
    </form>
  )
}

export function PersonNamePrompt() {
  const t = useT()
  const person = usePersonName()
  const localName = useLocalAccountName()
  const [skipped, setSkipped] = useState(false)
  if (person.kind !== 'ready' || person.name !== null || skipped) return null
  return (
    <div className="get-started-name">
      <span className="get-started-title">{t('sidebar.person.firstRun')}</span>
      <PersonNameForm
        key={localName ?? ''}
        person={person}
        initial={localName ?? ''}
        label={t('sidebar.person.name')}
        submitLabel={t('common.save')}
      />
      <button type="button" className="link-button" onClick={() => setSkipped(true)}>
        {t('sidebar.person.skip')}
      </button>
    </div>
  )
}
