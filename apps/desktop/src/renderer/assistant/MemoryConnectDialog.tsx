import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useId, useState } from 'react'
import type {
  MemoryAgentEndpoint,
  MemoryManagementApi,
  McpTokenRecord,
} from '../../shared/memoryManagement'
import { useT, type MessageKey } from '../i18n'
import { usePortalContainer } from './context'
import { copyConfigText } from './memoryManagementClient'
import { formatRecordDate } from './memorySettingsText'

export type ConnectPreset = 'claude-code' | 'cursor' | 'codex' | 'generic'

const PRESETS: readonly ConnectPreset[] = ['claude-code', 'cursor', 'codex', 'generic']

const PRESET_LABEL: Record<ConnectPreset, MessageKey> = {
  'claude-code': 'memory.management.connect.preset.claudeCode',
  cursor: 'memory.management.connect.preset.cursor',
  codex: 'memory.management.connect.preset.codex',
  generic: 'memory.management.connect.preset.generic',
}

function stdioJson(command: string, args: readonly string[], preset: ConnectPreset): string {
  if (preset === 'claude-code') {
    return `claude mcp add classify -- ${command} ${args.join(' ')}`
  }
  if (preset === 'codex') {
    return `[mcp_servers.classify]\ncommand = ${JSON.stringify(command)}\nargs = [${args.map((arg) => JSON.stringify(arg)).join(', ')}]`
  }
  return JSON.stringify({ mcpServers: { classify: { command, args: [...args] } } }, null, 2)
}

function httpConfig(url: string, token: string, preset: ConnectPreset): string {
  if (preset === 'claude-code') {
    return `claude mcp add --transport http classify ${url} --header "Authorization: Bearer ${token}"`
  }
  if (preset === 'codex') {
    return `[mcp_servers.classify]\nurl = ${JSON.stringify(url)}\nhttp_headers = { Authorization = ${JSON.stringify(`Bearer ${token}`)} }`
  }
  return JSON.stringify(
    {
      mcpServers: {
        classify: {
          url,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  )
}

function buildMcpConfig(
  endpoint: MemoryAgentEndpoint,
  preset: ConnectPreset,
  token: string | null,
): string | null {
  if (endpoint.httpUrl !== null) {
    return token === null ? null : httpConfig(endpoint.httpUrl, token, preset)
  }
  if (endpoint.stdio === null) return null
  return stdioJson(endpoint.stdio.command, endpoint.stdio.args, preset)
}

type TokenState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly tokens: readonly McpTokenRecord[] }
  | { readonly kind: 'error'; readonly message: string }

type EndpointState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly endpoint: MemoryAgentEndpoint }
  | { readonly kind: 'error'; readonly message: string }

export function MemoryConnectDialog({
  api,
  onClose,
}: {
  api: MemoryManagementApi
  onClose(): void
}) {
  const t = useT()
  const container = usePortalContainer()
  const presetLabelId = useId()
  const [tokensState, setTokensState] = useState<TokenState>({ kind: 'loading' })
  const [endpointState, setEndpointState] = useState<EndpointState>({ kind: 'loading' })
  const [secret, setSecret] = useState<string | null>(null)
  const [createdTokenId, setCreatedTokenId] = useState<string | null>(null)
  const [preset, setPreset] = useState<ConnectPreset>('claude-code')
  const [creating, setCreating] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const loadTokens = async () => {
    const result = await api.tokenList()
    if (!result.ok) {
      setTokensState({
        kind: 'error',
        message: t('memory.management.connect.tokensLoadFailed', { reason: result.error }),
      })
      return
    }
    setTokensState({
      kind: 'ready',
      tokens: result.value.tokens.filter((token) => token.revoked === null),
    })
  }

  useEffect(() => {
    let live = true
    void api.tokenList().then((result) => {
      if (!live) return
      if (!result.ok) {
        setTokensState({
          kind: 'error',
          message: t('memory.management.connect.tokensLoadFailed', { reason: result.error }),
        })
        return
      }
      setTokensState({
        kind: 'ready',
        tokens: result.value.tokens.filter((token) => token.revoked === null),
      })
    })
    void api.agentEndpoint().then((result) => {
      if (!live) return
      if (!result.ok) {
        setEndpointState({
          kind: 'error',
          message: t('memory.management.connect.endpointFailed', { reason: result.error }),
        })
        return
      }
      setEndpointState({ kind: 'ready', endpoint: result.value })
    })
    return () => {
      live = false
    }
  }, [api, t])

  const createToken = async () => {
    if (creating) return
    setCreating(true)
    setError(null)
    setCopied(false)
    const result = await api.tokenAdd({ name: 'Memory', readOnly: true })
    setCreating(false)
    if (!result.ok) {
      setError(t('memory.management.connect.createFailed', { reason: result.error }))
      return
    }
    setSecret(result.value.token)
    setCreatedTokenId(result.value.record.id)
    await loadTokens()
  }

  const revokeToken = async (id: string) => {
    if (revokingId !== null) return
    setRevokingId(id)
    setError(null)
    const result = await api.tokenRemove(id)
    setRevokingId(null)
    if (!result.ok) {
      setError(t('memory.management.connect.revokeFailed', { reason: result.error }))
      return
    }
    if (id === createdTokenId) {
      setSecret(null)
      setCreatedTokenId(null)
    }
    await loadTokens()
  }

  const config =
    endpointState.kind === 'ready' ? buildMcpConfig(endpointState.endpoint, preset, secret) : null
  const needsToken =
    endpointState.kind === 'ready' && endpointState.endpoint.httpUrl !== null && secret === null

  const copy = async () => {
    if (config === null) return
    setCopied(false)
    const ok = await copyConfigText(config)
    if (!ok) {
      setError(t('memory.management.connect.copyFailed'))
      return
    }
    setError(null)
    setCopied(true)
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="confirm-dialog memory-connect-dialog">
            <Dialog.Title className="confirm-dialog-title">
              {t('memory.management.connect.title')}
            </Dialog.Title>
            <Dialog.Description className="confirm-dialog-description">
              {t('memory.management.connect.description')}
            </Dialog.Description>

            <section
              className="memory-connect-section"
              aria-label={t('memory.management.connect.tokensTitle')}
            >
              <h3 className="memory-connect-heading">
                {t('memory.management.connect.tokensTitle')}
              </h3>
              <p className="settings-card-note">{t('memory.management.connect.createHint')}</p>
              <div className="memory-connect-create">
                <button
                  type="button"
                  className="text-button"
                  data-variant="primary"
                  disabled={creating}
                  onClick={() => void createToken()}
                >
                  {creating
                    ? t('memory.management.connect.creating')
                    : t('memory.management.connect.create')}
                </button>
              </div>
              {secret !== null && (
                <div className="memory-connect-secret-block" role="status">
                  <p className="settings-card-note">{t('memory.management.connect.created')}</p>
                  <code className="memory-connect-secret">{secret}</code>
                </div>
              )}
              {tokensState.kind === 'loading' && (
                <p className="settings-card-note">{t('common.loading')}</p>
              )}
              {tokensState.kind === 'error' && (
                <p className="settings-card-note" data-tone="danger" role="alert">
                  {tokensState.message}
                </p>
              )}
              {tokensState.kind === 'ready' && tokensState.tokens.length === 0 && (
                <p className="settings-card-note">{t('memory.management.connect.noTokens')}</p>
              )}
              {tokensState.kind === 'ready' && tokensState.tokens.length > 0 && (
                <ul className="memory-connect-tokens">
                  {tokensState.tokens.map((token) => (
                    <li key={token.id} className="memory-connect-token">
                      <div className="memory-connect-token-text">
                        <span className="memory-connect-token-name">{token.name}</span>
                        <span className="memory-connect-token-meta">
                          <span>
                            {t('memory.management.connect.tokenCreated', {
                              date: formatRecordDate(token.created),
                            })}
                          </span>
                          <span>
                            {token.lastUsed === null
                              ? t('memory.management.connect.tokenNeverUsed')
                              : t('memory.management.connect.tokenLastUsed', {
                                  date: formatRecordDate(token.lastUsed, true),
                                })}
                          </span>
                          <span>
                            {token.scope === 'read'
                              ? t('memory.management.connect.tokenReadOnly')
                              : t('memory.management.connect.tokenReadWrite')}
                          </span>
                        </span>
                      </div>
                      <button
                        type="button"
                        className="text-button"
                        data-variant="danger"
                        data-size="sm"
                        disabled={revokingId !== null}
                        onClick={() => void revokeToken(token.id)}
                      >
                        {revokingId === token.id
                          ? t('memory.management.connect.revoking')
                          : t('memory.management.connect.revoke')}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section
              className="memory-connect-section"
              aria-label={t('memory.management.connect.configTitle')}
            >
              <h3 className="memory-connect-heading" id={presetLabelId}>
                {t('memory.management.connect.presetLabel')}
              </h3>
              <div className="memory-filter-tabs" role="group" aria-labelledby={presetLabelId}>
                {PRESETS.map((entry) => (
                  <button
                    key={entry}
                    type="button"
                    className="memory-filter-tab"
                    aria-pressed={preset === entry}
                    onClick={() => {
                      setPreset(entry)
                      setCopied(false)
                    }}
                  >
                    {t(PRESET_LABEL[entry])}
                  </button>
                ))}
              </div>
              {endpointState.kind === 'loading' && (
                <p className="settings-card-note">{t('common.loading')}</p>
              )}
              {endpointState.kind === 'error' && (
                <p className="settings-card-note" data-tone="danger" role="alert">
                  {endpointState.message}
                </p>
              )}
              {endpointState.kind === 'ready' && config === null && (
                <p className="settings-card-note">
                  {needsToken
                    ? t('memory.management.connect.needToken')
                    : t('memory.management.connect.unavailable')}
                </p>
              )}
              {config !== null && <pre className="memory-connect-config">{config}</pre>}
              <div className="memory-connect-actions">
                {copied && (
                  <span className="status-line" data-tone="ok" role="status">
                    <span className="status-line-dot" aria-hidden="true" />
                    <span>{t('common.copied')}</span>
                  </span>
                )}
                <button
                  type="button"
                  className="text-button"
                  data-variant="primary"
                  disabled={config === null}
                  onClick={() => void copy()}
                >
                  {t('memory.management.connect.copyConfig')}
                </button>
              </div>
            </section>

            {error !== null && (
              <p className="settings-card-note" data-tone="danger" role="alert">
                {error}
              </p>
            )}

            <div className="confirm-dialog-actions">
              <button type="button" className="text-button" onClick={onClose}>
                {t('common.close')}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
