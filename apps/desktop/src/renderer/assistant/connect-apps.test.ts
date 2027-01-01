import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ServerCatalogPlugin,
  ServerConnection,
  ServerConnector,
} from '../../shared/server-connectors'
import {
  alternativeConnector,
  attentionCount,
  connectedApps,
  firstAttention,
  gatewayConnector,
  includedItems,
  isPluginConnected,
  legacyOnlyGoogleConnection,
  macConnector,
  needsGateway,
  passwordConnector,
  pluginMatchesQuery,
  visibleApps,
  type AppStore,
} from './connect-apps'

afterEach(() => {
  vi.unstubAllEnvs()
})

function plugin(id: string, change: Partial<ServerCatalogPlugin> = {}): ServerCatalogPlugin {
  const summary = change.summary ?? id
  return {
    id,
    title: id,
    summary,
    version: '1.0.0',
    installed: false,
    icon: id,
    image: null,
    category: 'more',
    developer: 'Maru',
    website: '',
    description: summary,
    recommended: false,
    parts: [],
    skills: [],
    connectors: [],
    ...change,
  }
}

const gmail = plugin('gmail', {
  title: 'Gmail',
  category: 'communication',
  description: 'Read mail and leave replies as drafts.',
  recommended: true,
  connectors: [{ id: 'gmail', title: 'Gmail', auth: 'oauth', keyFields: [] }],
})

const calendar = plugin('google-calendar', {
  title: 'Google Calendar',
  category: 'productivity',
  description: 'See the day and add events.',
  recommended: true,
  connectors: [{ id: 'calendar', title: 'Google Calendar', auth: 'oauth', keyFields: [] }],
})

const googleDocs = plugin('google-docs', {
  title: 'Google Docs',
  category: 'productivity',
  connectors: [{ id: 'docs-mcp', title: 'Google Docs (Google MCP)', auth: 'oauth', keyFields: [] }],
})

const googleSheets = plugin('google-sheets', {
  title: 'Google Sheets',
  category: 'productivity',
  connectors: [
    { id: 'sheets-mcp', title: 'Google Sheets (Google MCP)', auth: 'oauth', keyFields: [] },
  ],
})

const googleSlides = plugin('google-slides', {
  title: 'Google Slides',
  category: 'productivity',
  connectors: [
    { id: 'slides-mcp', title: 'Google Slides (Google MCP)', auth: 'oauth', keyFields: [] },
  ],
})

const reminders = plugin('reminders', {
  title: 'Reminders',
  category: 'this-mac',
  connectors: [{ id: 'reminders', title: 'Reminders', auth: 'local', keyFields: [] }],
})

const localNotes: ServerConnector = {
  id: 'notes-local',
  title: 'Notes',
  plugin: 'notes-local',
  icon: null,
  transport: 'stdio',
  target: 'notes',
  auth: 'local',
  enabled: true,
  keyFields: [],
  connections: [],
}

const flow = plugin('flow', { title: 'Flow', category: 'productivity' })
const figma = plugin('figma', { title: 'Figma', category: 'design-media' })

function shown(store: AppStore): [string, string[]][] {
  return store.sections.map((section) => [section.heading, section.apps.map((item) => item.title)])
}

describe('connect apps store', () => {
  it('lists every catalog app under All: recommended first, then the rest, then This Mac', () => {
    const found = visibleApps([flow, gmail, reminders, figma, calendar], [localNotes], 'all', '')
    expect(shown(found)).toEqual([
      ['Recommended for you', ['Gmail', 'Google Calendar']],
      ['All apps', ['Figma', 'Flow']],
      ['This Mac', ['Notes', 'Reminders']],
    ])
  })

  it('leaves out an empty All section', () => {
    expect(shown(visibleApps([flow], [], 'all', ''))).toEqual([['All apps', ['Flow']]])
  })

  it('matches a draft search to Gmail and not Google Calendar', () => {
    expect(pluginMatchesQuery(gmail, 'draft')).toBe(true)
    expect(pluginMatchesQuery(calendar, 'draft')).toBe(false)
    const found = visibleApps([gmail, calendar], [], 'all', 'draft')
    expect(shown(found)).toEqual([['Results', ['Gmail']]])
  })

  it('filters the Communication chip to Gmail', () => {
    const found = visibleApps([gmail, calendar], [], 'communication', '')
    expect(shown(found)).toEqual([['Communication', ['Gmail']]])
  })

  it('lists Gmail once, with the connector icon, when the skill repeats the name', () => {
    const withSkill = plugin('gmail', {
      title: 'Gmail',
      skills: [{ name: 'gmail', description: 'Read mail and leave replies as drafts.' }],
      connectors: [{ id: 'gmail', title: 'Gmail', auth: 'oauth', keyFields: [] }],
    })
    expect(includedItems(withSkill)).toEqual([
      { key: 'gmail', title: 'Gmail', icon: 'gmail', image: null },
    ])
  })

  it('keeps a skill whose name is not a connector', () => {
    const mail = plugin('workspace', {
      title: 'Mail, calendar, and files',
      skills: [{ name: 'triage', description: 'Sort the inbox.' }],
      connectors: [
        { id: 'mail', title: 'Mail', auth: 'oauth', keyFields: [] },
        { id: 'files', title: 'Files', auth: 'oauth', keyFields: [] },
      ],
    })
    expect(includedItems(mail)).toEqual([
      { key: 'mail', title: 'Mail', icon: 'workspace', image: null },
      { key: 'files', title: 'Files', icon: 'workspace', image: null },
      { key: 'triage', title: 'Triage', icon: 'workspace', image: null },
    ])
  })

  it('shows the app mark on a Google MCP row that has no logo of its own', () => {
    const withMcp = plugin('gmail', {
      title: 'Gmail',
      connectors: [
        { id: 'gmail', title: 'Gmail', auth: 'oauth', keyFields: [] },
        { id: 'gmail-mcp', title: 'Gmail (Google MCP)', auth: 'oauth', keyFields: [] },
      ],
    })
    expect(includedItems(withMcp).map((item) => item.icon)).toEqual(['gmail', 'gmail'])
  })

  it('lists This Mac apps and local connectors', () => {
    const found = visibleApps([gmail, reminders], [localNotes], 'this-mac', '')
    expect(shown(found)).toEqual([['This Mac', ['Notes', 'Reminders']]])
  })
})

describe('Google gateway and MCP connectors', () => {
  it('has no gateway path for Docs, Sheets, or Slides', () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    for (const app of [googleDocs, googleSheets, googleSlides]) {
      expect(gatewayConnector(app)).toBeNull()
      expect(needsGateway(app, '')).toBe(false)
    }
    expect(gatewayConnector(gmail)?.id).toBe('gmail')
    expect(gatewayConnector(calendar)?.id).toBe('calendar')
    expect(needsGateway(gmail, '')).toBe(false)
    expect(needsGateway(gmail, 'https://gateway.example.com')).toBe(false)
  })

  it('uses the Google MCP connector for the three new apps when the switch is on', () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    expect(passwordConnector(googleDocs)?.id).toBe('docs-mcp')
    expect(passwordConnector(googleSheets)?.id).toBe('sheets-mcp')
    expect(passwordConnector(googleSlides)?.id).toBe('slides-mcp')
    expect(needsGateway(gmail, '')).toBe(false)
    const withMcp = plugin('gmail', {
      connectors: [
        { id: 'gmail', title: 'Gmail', auth: 'oauth', keyFields: [] },
        { id: 'gmail-mcp', title: 'Gmail (Google MCP)', auth: 'oauth', keyFields: [] },
      ],
    })
    expect(passwordConnector(withMcp)?.id).toBe('gmail-mcp')
  })
})

describe('alternative connector', () => {
  it('finds the key connector of an app with an OAuth connector', () => {
    const app = plugin('figma', {
      title: 'Figma',
      category: 'design-media',
      connectors: [
        { id: 'figma', title: 'Figma', auth: 'oauth', keyFields: [] },
        {
          id: 'figma-token',
          title: 'Figma (access token)',
          auth: 'key',
          keyFields: [{ id: 'token', label: 'Personal access token', secret: true }],
        },
      ],
    })
    expect(alternativeConnector(app, 'figma')?.id).toBe('figma-token')
    expect(alternativeConnector(app, 'figma-token')).toBeNull()
  })
})

describe('iCloud on a Mac in the store', () => {
  const icloud = {
    id: 'icloud',
    title: 'iCloud',
    summary: '',
    version: '1.0.0',
    installed: false,
    icon: 'icloud',
    image: null,
    category: 'productivity',
    developer: 'Maru',
    website: '',
    description: '',
    recommended: false,
    parts: [
      { id: 'mail', title: 'Mail', icon: 'icloud-mail' },
      { id: 'calendar', title: 'Calendar', icon: 'icloud-calendar' },
    ],
    skills: [{ name: 'icloud', description: '' }],
    connectors: [
      { id: 'icloud', title: 'iCloud', auth: 'key', keyFields: [] },
      { id: 'icloud-mac', title: 'iCloud on a Mac', auth: 'key', keyFields: [] },
    ],
  } satisfies ServerCatalogPlugin

  it('lists the parts under Includes and offers This Mac only on a Mac', () => {
    expect(includedItems(icloud)).toEqual([
      { key: 'mail', title: 'Mail', icon: 'icloud-mail', image: null },
      { key: 'calendar', title: 'Calendar', icon: 'icloud-calendar', image: null },
    ])
    expect(includedItems({ ...icloud, parts: [] }).map((item) => item.title)).toEqual(['iCloud'])
    expect(macConnector(icloud, null)).toBeNull()
    expect(macConnector(icloud, { device: 'dev-mac', name: 'Test Mac' })?.id).toBe('icloud-mac')
    expect(passwordConnector(icloud)?.id).toBe('icloud')
  })
})

describe('Google MCP active connection state', () => {
  const drivePlugin = plugin('google-drive', {
    title: 'Google Drive',
    category: 'productivity',
    connectors: [
      { id: 'drive', title: 'Google Drive', auth: 'oauth', keyFields: [] },
      { id: 'drive-mcp', title: 'Google Drive (Google MCP)', auth: 'oauth', keyFields: [] },
    ],
  })
  function connection(
    connector: string,
    id: string,
    state: ServerConnection['state'] = 'connected',
  ): ServerConnection {
    return {
      id,
      connector,
      label: 'school',
      state,
      detail: null,
      lastError: null,
      scopes: [],
      notes: '',
      tools: [],
      toolsFetchedAt: null,
      isDefault: false,
      account: null,
    }
  }
  function connector(
    id: string,
    states: ServerConnection['state'][],
    pluginId: string = 'google-drive',
  ): ServerConnector {
    return {
      id,
      title: id,
      plugin: pluginId,
      icon: null,
      transport: 'http',
      target: 'https://example.com/mcp',
      auth: 'oauth',
      enabled: true,
      keyFields: [],
      connections: states.map((state, index) => connection(id, `${id}-${String(index)}`, state)),
    }
  }

  it('does not count a legacy gateway connection when the Google MCP switch is on', () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const connectors = [connector('drive', ['connected']), connector('drive-mcp', [])]
    expect(isPluginConnected(drivePlugin, connectors)).toBe(false)
    expect(legacyOnlyGoogleConnection(drivePlugin, connectors)).toBe(true)
  })

  it('counts the official Google MCP connection when it is connected', () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const connectors = [connector('drive', ['connected']), connector('drive-mcp', ['connected'])]
    expect(isPluginConnected(drivePlugin, connectors)).toBe(true)
    expect(legacyOnlyGoogleConnection(drivePlugin, connectors)).toBe(false)
  })

  it('does not treat an official connection that needs sign-in as legacy only', () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const connectors = [connector('drive', ['connected']), connector('drive-mcp', ['needs_auth'])]
    expect(isPluginConnected(drivePlugin, connectors)).toBe(false)
    expect(legacyOnlyGoogleConnection(drivePlugin, connectors)).toBe(false)
  })

  it('keeps the legacy gateway connection when the Google MCP switch is off', () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '0')
    const connectors = [connector('drive', ['connected']), connector('drive-mcp', [])]
    expect(isPluginConnected(drivePlugin, connectors)).toBe(true)
    expect(legacyOnlyGoogleConnection(drivePlugin, connectors)).toBe(false)
  })

  it('keeps multi-connector apps connected through either connector', () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const figmaPlugin = plugin('figma', {
      title: 'Figma',
      category: 'design-media',
      connectors: [
        { id: 'figma', title: 'Figma', auth: 'oauth', keyFields: [] },
        { id: 'figma-token', title: 'Figma (access token)', auth: 'key', keyFields: [] },
      ],
    })
    expect(
      isPluginConnected(figmaPlugin, [
        connector('figma', ['connected'], 'figma'),
        connector('figma-token', [], 'figma'),
      ]),
    ).toBe(true)
    expect(
      isPluginConnected(figmaPlugin, [
        connector('figma', [], 'figma'),
        connector('figma-token', ['connected'], 'figma'),
      ]),
    ).toBe(true)
  })
})

describe('connection attention', () => {
  function connection(state: ServerConnection['state'], id: string = state): ServerConnection {
    return {
      id,
      connector: 'mail',
      label: id,
      state,
      detail: null,
      lastError: null,
      scopes: [],
      notes: '',
      tools: [],
      toolsFetchedAt: null,
      isDefault: false,
      account: null,
    }
  }
  function connector(
    id: string,
    states: ServerConnection['state'][],
    change: Partial<ServerConnector> = {},
  ): ServerConnector {
    return {
      id,
      title: id,
      plugin: id,
      icon: null,
      transport: 'http',
      target: 'https://example.com/mcp',
      auth: 'oauth',
      enabled: true,
      keyFields: [],
      connections: states.map((state, index) => connection(state, `${id}-${String(index)}`)),
      ...change,
    }
  }

  it('counts error, sign-in, and permission states on enabled connectors only', () => {
    expect(
      attentionCount([
        connector('a', ['connected', 'error', 'needs_auth']),
        connector('b', ['needs_permission', 'loading', 'disabled']),
        connector('c', ['error'], { enabled: false }),
      ]),
    ).toBe(3)
  })

  it('lists a failing app before a working one and keeps a custom connector with no account', () => {
    const working = plugin('zeta', { title: 'Zeta' })
    const failing = plugin('omega', { title: 'Omega' })
    const found = connectedApps(
      [working, failing],
      [
        connector('zeta', ['connected']),
        connector('omega', ['connected', 'error']),
        connector('own', [], { plugin: null }),
      ],
    )
    expect(found.map((item) => item.id)).toEqual(['omega', 'zeta', 'own'])
  })

  it('gives a custom connector its stored icon as the mark of its row and its Includes', () => {
    const icon = 'data:image/png;base64,iVBORw0KGgo='
    const [own, plain] = connectedApps(
      [],
      [
        connector('team-wiki', [], { plugin: null, title: 'Team wiki', icon }),
        connector('zz-notes', [], { plugin: null, title: 'Zz notes' }),
      ],
    )
    expect(own).toMatchObject({ id: 'team-wiki', icon: 'team-wiki', image: icon })
    expect(plain).toMatchObject({ id: 'zz-notes', image: null })
    if (own === undefined) throw new Error('no custom app')
    expect(includedItems(own)).toEqual([
      { key: 'team wiki', title: 'Team wiki', icon: 'team-wiki', image: icon },
    ])
  })

  it('finds the first failing connection of an app', () => {
    const found = firstAttention([
      connector('a', ['connected']),
      connector('b', ['connected', 'error']),
    ])
    expect(found?.connector.id).toBe('b')
    expect(found?.connection.state).toBe('error')
  })
})
