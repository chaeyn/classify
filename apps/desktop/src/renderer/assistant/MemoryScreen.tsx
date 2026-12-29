import { MEMORY_EXTERNAL_SYNC_FEATURE } from '@chaeyn/classify-protocol'
import { useState } from 'react'
import {
  MEMORY_AGENT_MCP_FEATURE,
  MEMORY_HISTORY_FEATURE,
  MEMORY_SOURCE_KINDS_FEATURE,
  type MemoryManagementApi,
} from '../../shared/memoryManagement'
import type { MemoryRecordsApi } from '../../shared/memoryRecords'
import { useT } from '../i18n'
import { MemoryHistory } from './MemoryHistory'
import { MemoryHub } from './MemoryHub'
import { useMemoryFeature } from './memoryManagementClient'
import { MemoryOverview } from './MemoryOverview'
import { MemorySources } from './MemorySources'
import { useServerDevices } from './useServerDevices'
import './memory-records.css'
import './memory-management.css'

type View = 'hub' | 'overview' | 'sources' | 'history'

export function MemoryScreen({
  records,
  api,
  onOpenImport,
}: {
  records: MemoryRecordsApi
  api: MemoryManagementApi
  onOpenImport?: (() => void) | undefined
}) {
  const t = useT()
  const [view, setView] = useState<View>('hub')
  const sourceFeature = useMemoryFeature(MEMORY_SOURCE_KINDS_FEATURE)
  const historyFeature = useMemoryFeature(MEMORY_HISTORY_FEATURE)
  const agentFeature = useMemoryFeature(MEMORY_AGENT_MCP_FEATURE)
  const exportFeature = useMemoryFeature(MEMORY_EXTERNAL_SYNC_FEATURE)
  const devicesSnapshot = useServerDevices()
  const devices =
    devicesSnapshot.state === 'ready' || devicesSnapshot.state === 'offline'
      ? (devicesSnapshot.devices ?? [])
      : []

  return (
    <section
      className="memory-settings memory-management"
      aria-label={t('memory.title')}
      data-view={view}
    >
      {view === 'hub' && (
        <MemoryHub
          api={api}
          sourceFeature={sourceFeature}
          historyFeature={historyFeature}
          agentFeature={agentFeature}
          onOpen={(next) => setView(next)}
          onOpenImport={onOpenImport}
        />
      )}
      {view === 'overview' && (
        <MemoryOverview
          records={records}
          api={api}
          sourceFeature={sourceFeature}
          devices={devices}
          onBack={() => setView('hub')}
        />
      )}
      {view === 'sources' && (
        <MemorySources
          api={api}
          sourceFeature={sourceFeature}
          exportFeature={exportFeature}
          devices={devices}
          onBack={() => setView('hub')}
        />
      )}
      {view === 'history' && <MemoryHistory api={api} onBack={() => setView('hub')} />}
    </section>
  )
}
