import { useState } from 'react'
import { Icon } from '../../assistant/icons'
import type { DocumentsBackup } from '../../../shared/documents'
import { useDocumentsSnapshot } from '../catalog'
import { documentHeader, savePlaceName } from '../status/copy'
import { saveMarkLabel, saveMarkName, type SaveMark } from './saveMark'
import { useT, type MessageKey } from '../../i18n'
import './page.css'

const EMPTY_BACKUP: DocumentsBackup = { at: null, documentSeq: 0 }

const MARK_LABELS: Record<SaveMark, MessageKey> = {
  Saved: 'artifacts.save.saved',
  'Saving…': 'common.saving',
  Offline: 'artifacts.save.offline',
}

export function DocumentSaveMark({ documentId }: { documentId: string }) {
  const t = useT()
  const snapshot = useDocumentsSnapshot()
  const save = snapshot.saves.find((row) => row.id === documentId) ?? null
  const [now] = useState(() => Date.now())
  const offline = snapshot.offline || save?.offline === true
  const header = documentHeader({
    place: savePlaceName(
      typeof window === 'undefined' ? 'linux' : (window.classify?.platform ?? 'linux'),
    ),
    pending: save?.pending ?? 0,
    offline,
    level: save?.level ?? 'server',
    backup: snapshot.backup ?? EMPTY_BACKUP,
    now,
  })
  const label = saveMarkLabel({
    offline,
    pending: save?.pending ?? 0,
    level: save?.level ?? 'server',
  })
  const detail = [header.state, ...header.lines].join(' ')
  return (
    <span
      className="document-save-mark"
      role="status"
      data-mark={saveMarkName(label)}
      title={detail}
    >
      <Icon name="cloud" size={14} />
      <span className="document-save-mark-label">{t(MARK_LABELS[label])}</span>
      <span className="document-save-detail" aria-hidden="true" data-ui-audit-ignore>
        {detail}
      </span>
    </span>
  )
}
