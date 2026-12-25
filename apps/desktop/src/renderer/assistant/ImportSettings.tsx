import { useRef, useState } from 'react'
import { type DesignerPackRef, type DesignerSourcesResult } from '../../shared/assistant'
import { snapshotChoices, type ServerDevicesSnapshot } from '../../shared/server-devices'
import {
  IMPORT_COMPUTER,
  importNeedsBot,
  importPathLabel,
  importPlaces,
  type ImportApi,
  type ImportSourceId,
} from '../../shared/import'
import { Markdown } from './Markdown'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { Group, Row } from './ui'
import './import-settings.css'
import { useT } from '../i18n'

const SOURCES: { id: ImportSourceId; label: string }[] = [
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'grok-bot', label: 'Grok Bot' },
]

type BotOption = { id: string; name: string }

type ImportDesigner = {
  sources(): Promise<DesignerSourcesResult>
  open(packs: DesignerPackRef[]): Promise<{ ok: true } | { ok: false; error: string }>
}

type DesignerPack = Extract<DesignerSourcesResult, { ok: true }>['packs'][number]

const packKey = (pack: DesignerPackRef) => `${pack.source}\u0000${pack.device}`

export function ImportSettings({
  api,
  bots,
  devices,
  platform,
  designer = null,
}: {
  api: ImportApi
  bots: readonly BotOption[]
  devices: ServerDevicesSnapshot
  platform: string
  designer?: ImportDesigner | null
}) {
  const t = useT()
  const designFeature = useServerFeature('designer.recommend')
  const [source, setSource] = useState<ImportSourceId>('claude-code')
  const [bot, setBot] = useState('')
  const [placeId, setPlaceId] = useState('')
  const [dataPath, setDataPath] = useState<string | null>(null)
  const [exportPath, setExportPath] = useState<string | null>(null)
  const [bundlePath, setBundlePath] = useState<string | null>(null)
  const [report, setReport] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [running, setRunning] = useState(false)
  const [skillNote, setSkillNote] = useState<string | null>(null)
  const [packs, setPacks] = useState<readonly DesignerPack[] | null>(null)
  const [picked, setPicked] = useState<readonly string[]>([])
  const [designError, setDesignError] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const beforePacks = useRef<Promise<readonly DesignerPack[]> | null>(null)

  if (devices.state === 'loading')
    return <p className="settings-lede">{t('system.import.loadingDevices')}</p>
  if (devices.state === 'failed') {
    return (
      <p className="import-alert" role="alert">
        {devices.error}
      </p>
    )
  }
  if (devices.state !== 'ready') {
    return <p className="settings-lede">{t('system.import.reconnect')}</p>
  }

  const places = importPlaces(snapshotChoices(devices), platform).map((place) =>
    place.id === IMPORT_COMPUTER ? { ...place, label: t('system.thisComputer') } : place,
  )
  const selectedPlace = places.some((place) => place.id === placeId)
    ? placeId
    : (places[0]?.id ?? '')
  const needsBot = importNeedsBot(source)
  const blocked = running || places.length === 0 || (needsBot && bot === '')
  const botTitle = needsBot && bot === '' ? t('system.import.chooseBot') : undefined

  const submit = (dryRun: boolean): void => {
    const place = places.find((item) => item.id === selectedPlace)
    if (place === undefined || blocked) return
    setRunning(true)
    setDone(false)
    setConflict(false)
    setError(null)
    setProgress(null)
    setPacks(null)
    setDesignError(null)
    if (designer !== null && !dryRun && designFeature.kind !== 'missing') {
      beforePacks.current = designer
        .sources()
        .then((result) => (result.ok ? result.packs : []))
        .catch(() => [])
    }
    void api
      .run(
        {
          source,
          place:
            place.id === IMPORT_COMPUTER ? { kind: 'computer' } : { kind: 'device', id: place.id },
          bot: needsBot && bot !== '' ? bot : null,
          exportPath: source === 'grok-bot' ? exportPath : null,
          bundlePath: source === 'grok-bot' ? bundlePath : null,
          dataPath: source === 'grok-bot' ? dataPath : null,
          dryRun,
        },
        setProgress,
      )
      .then((result) => {
        setRunning(false)
        setProgress(null)
        if (!result.ok) {
          if ('conflict' in result) setConflict(true)
          else setError(result.error)
          return
        }
        setReport(result.report)
        setDone(result.done)
        if (designer !== null && result.done && designFeature.kind !== 'missing') {
          void showPacks(result.done)
        }
      })
  }

  const showPacks = async (done: boolean): Promise<void> => {
    if (designer === null || !done) return
    const result = await designer.sources()
    if (!result.ok) {
      setDesignError(result.error)
      return
    }
    const before = new Map(
      ((await beforePacks.current) ?? []).map((pack) => [packKey(pack), pack.importedAt] as const),
    )
    const fresh = result.packs.filter(
      (pack) =>
        pack.source === source &&
        (!before.has(packKey(pack)) || (before.get(packKey(pack)) ?? '') < pack.importedAt),
    )
    setPacks(result.packs)
    setPicked(fresh.map((pack) => packKey(pack)))
  }

  const openDesigner = (): void => {
    if (designer === null || picked.length === 0) return
    const chosen = (packs ?? [])
      .filter((pack) => picked.includes(packKey(pack)))
      .map((pack) => ({ source: pack.source, device: pack.device }))
    setOpening(true)
    setDesignError(null)
    void designer.open(chosen).then((result) => {
      setOpening(false)
      if (!result.ok) setDesignError(result.error)
    })
  }

  const pick = (which: 'data' | 'export' | 'bundle'): void => {
    setError(null)
    const chosen = which === 'bundle' ? api.pickBundle() : api.pickFolder()
    void chosen.then((result) => {
      if (!result.ok) {
        if (!('cancelled' in result)) setError(result.error)
        return
      }
      if (which === 'data') setDataPath(result.path)
      else if (which === 'export') setExportPath(result.path)
      else setBundlePath(result.path)
    })
  }

  const saveSkill = (): void => {
    setError(null)
    setSkillNote(null)
    void api.saveSkill().then((result) => {
      if (!result.ok) {
        if (!('cancelled' in result)) setError(result.error)
        return
      }
      setSkillNote(t('system.import.saved', { name: importPathLabel(result.path) }))
    })
  }

  return (
    <div className="import-settings">
      <p className="settings-lede">{t('system.import.lede')}</p>
      <Group title={t('system.import.source')}>
        <Row label={t('system.import.source')} description={t('system.import.sourceDescription')}>
          <select
            aria-label={t('system.import.source')}
            className="text-input import-field"
            value={source}
            disabled={running}
            onChange={(event) => {
              const next = event.target.value
              if (next === 'claude-code' || next === 'codex' || next === 'grok-bot') setSource(next)
            }}
          >
            {SOURCES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </Row>
        {needsBot && (
          <Row label={t('system.import.bot')} description={t('system.import.botDescription')}>
            <select
              aria-label={t('system.import.bot')}
              className="text-input import-field"
              value={bot}
              disabled={running}
              onChange={(event) => setBot(event.target.value)}
            >
              <option value="">{t('system.import.chooseBot')}</option>
              {bots.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </Row>
        )}
        <Row label={t('system.import.place')} description={t('system.import.placeDescription')}>
          <select
            aria-label={t('system.import.place')}
            className="text-input import-field"
            value={selectedPlace}
            disabled={running || places.length === 0}
            onChange={(event) => setPlaceId(event.target.value)}
          >
            {places.map((place) => (
              <option key={place.id} value={place.id}>
                {place.label}
              </option>
            ))}
          </select>
        </Row>
        {source === 'grok-bot' && (
          <>
            <Row
              label={t('system.import.dataFolder')}
              description={t('system.import.dataFolderDescription')}
            >
              <button
                type="button"
                className="text-button import-pick"
                disabled={running}
                onClick={() => pick('data')}
              >
                {dataPath === null ? t('system.import.chooseFolder') : importPathLabel(dataPath)}
              </button>
            </Row>
            <Row
              label={t('system.import.exportFolder')}
              description={t('system.import.exportFolderDescription')}
            >
              <button
                type="button"
                className="text-button import-pick"
                disabled={running}
                onClick={() => pick('export')}
              >
                {exportPath === null
                  ? t('system.import.chooseFolder')
                  : importPathLabel(exportPath)}
              </button>
            </Row>
            <Row
              label={t('system.import.bundle')}
              description={t('system.import.bundleDescription')}
            >
              <button
                type="button"
                className="text-button import-pick"
                aria-label={t('system.import.bundleZip')}
                disabled={running}
                onClick={() => pick('bundle')}
              >
                {bundlePath === null ? t('system.import.chooseZip') : importPathLabel(bundlePath)}
              </button>
            </Row>
          </>
        )}
      </Group>
      {source === 'grok-bot' && (
        <Group title={t('system.import.exportSkill')}>
          <Row
            label={t('system.import.exportSkill')}
            description={t('system.import.exportSkillDescription')}
          >
            <button
              type="button"
              className="text-button import-skill"
              disabled={running}
              onClick={saveSkill}
            >
              {t('system.import.saveSkill')}
            </button>
          </Row>
          {skillNote !== null && (
            <p className="settings-card-note import-status" role="status">
              {skillNote}
            </p>
          )}
        </Group>
      )}
      <div className="import-actions">
        <button
          type="button"
          className="text-button"
          disabled={blocked}
          title={botTitle}
          onClick={() => submit(true)}
        >
          {t('system.move.check')}
        </button>
        <button
          type="button"
          className="text-button"
          data-variant="primary"
          disabled={blocked}
          title={botTitle}
          onClick={() => submit(false)}
        >
          {t('system.import.import')}
        </button>
      </div>
      {progress !== null && (
        <p className="import-status" role="status">
          {progress}
        </p>
      )}
      {conflict && (
        <p className="import-alert" role="alert">
          {t('system.import.conflict')}
        </p>
      )}
      {error !== null && (
        <p className="import-alert" role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="import-done" role="status">
          {t('system.import.imported')}
        </p>
      )}
      {report !== null && (
        <section aria-label={t('system.import.report')} className="import-report">
          <Markdown text={report} />
        </section>
      )}
      {designer !== null && done && designFeature.kind === 'missing' && (
        <Group title={t('system.import.designTitle')}>
          <UpdateNeeded missing={designFeature.missing} />
        </Group>
      )}
      {packs !== null && packs.length > 0 && designFeature.kind !== 'missing' && (
        <Group title={t('system.import.designTitle')}>
          <p className="settings-card-note">{t('system.import.designDescription')}</p>
          <ul className="import-design-packs">
            {packs.map((pack) => {
              const packText = t('system.import.designPack', {
                source: pack.source,
                device: pack.device,
              })
              const projectsText = t('system.import.designProjects', {
                count: pack.projects.length,
              })
              return (
                <li key={packKey(pack)}>
                  <label className="import-design-check" aria-label={`${packText} ${projectsText}`}>
                    <input
                      type="checkbox"
                      checked={picked.includes(packKey(pack))}
                      onChange={(event) =>
                        setPicked((current) =>
                          event.target.checked
                            ? [...current, packKey(pack)]
                            : current.filter((key) => key !== packKey(pack)),
                        )
                      }
                    />
                    <span className="import-design-text">
                      <span>{packText}</span>
                      <span>{projectsText}</span>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          <div className="import-actions">
            <button
              type="button"
              className="text-button"
              data-variant="primary"
              disabled={picked.length === 0 || opening}
              onClick={openDesigner}
            >
              {t('system.import.designContinue')}
            </button>
          </div>
          {designError !== null && (
            <p className="import-alert" role="alert">
              {designError}
            </p>
          )}
        </Group>
      )}
    </div>
  )
}
