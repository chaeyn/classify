import type {
  ServerCatalogPlugin,
  ServerConnection,
  ServerConnector,
  ServerConnectorResult,
  ServerConnectorsApi,
  ServerConnectorsSnapshot,
  ServerConnectorTool,
} from '../../shared/server-connectors'
import { googleMcpEnabled, isGoogleMcpConnector } from '../../shared/google-workspace'

const AT = '2026-11-20T09:30:00.000Z'

const WIKI_ICON = `data:image/svg+xml;base64,${btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
    '<rect width="32" height="32" rx="7" fill="#2f6fde"/>' +
    '<path d="M9 8h9l5 5v11H9z" fill="#fff"/>' +
    '<path d="M18 8v5h5" fill="#c9d9f6"/>' +
    '<path d="M12 17h8M12 20.5h6" stroke="#2f6fde" stroke-width="1.6" stroke-linecap="round"/>' +
    '</svg>',
)}`

function tool(name: string, effect: ServerConnectorTool['effect'], description: string) {
  return { name, title: name.replace(/_/g, ' '), description, effect, chosen: false }
}

const GOOGLE_AUTH = 'https://www.googleapis.com/auth/'

function googleScopes(scopes: readonly string[]): string[] {
  return ['openid', 'email', 'profile', ...scopes.map((scope) => `${GOOGLE_AUTH}${scope}`)]
}

function connection(
  connector: string,
  label: string,
  change: Partial<ServerConnection> = {},
): ServerConnection {
  return {
    id: `${connector}-${label}`,
    connector,
    label,
    state: 'connected',
    detail: null,
    lastError: null,
    scopes: [],
    notes: '',
    tools: [],
    toolsFetchedAt: AT,
    isDefault: false,
    account: null,
    ...change,
  }
}

function seed(): ServerConnector[] {
  return [
    {
      id: 'notes',
      title: 'Notes',
      plugin: 'notes',
      icon: null,
      transport: 'http',
      target: 'https://notes.example.com/mcp',
      auth: 'oauth',
      enabled: true,
      keyFields: [],
      connections: [
        connection('notes', 'work', {
          isDefault: true,
          account: 'work@example.com',
          notes: 'The company workspace. Search before creating a page.',
          tools: [
            tool('search_pages', 'read', 'Search pages by title and text.'),
            tool('create_page', 'write', 'Create a page in a workspace.'),
            tool('send_comment', 'send', 'Comment on a page as you.'),
            tool('delete_page', 'irreversible', 'Delete a page for everyone.'),
          ],
        }),
        connection('notes', 'personal', { state: 'needs_auth', toolsFetchedAt: null }),
      ],
    },
    {
      id: 'mail',
      title: 'Mail',
      plugin: 'workspace',
      icon: null,
      transport: 'http',
      target: 'https://mail.example.com/mcp',
      auth: 'oauth',
      enabled: true,
      keyFields: [],
      connections: [
        connection('mail', 'school', {
          isDefault: true,
          account: 'school@example.com',
          state: 'needs_permission',
          detail: 'mail.send',
        }),
      ],
    },
    {
      id: 'chat',
      title: 'Team chat',
      plugin: 'chat',
      icon: null,
      transport: 'http',
      target: 'https://chat.example.com/mcp',
      auth: 'oauth',
      enabled: true,
      keyFields: [],
      connections: [
        connection('chat', 'work', {
          isDefault: true,
          state: 'error',
          lastError: 'The server did not answer in 30 seconds.',
        }),
      ],
    },
    {
      id: 'design',
      title: 'Design',
      plugin: 'design',
      icon: null,
      transport: 'stdio',
      target: 'node server/index.js',
      auth: 'key',
      enabled: true,
      keyFields: [{ id: 'token', label: 'Personal access token', secret: true }],
      connections: [connection('design', 'studio', { isDefault: true, state: 'loading' })],
    },
    {
      id: 'files',
      title: 'Files',
      plugin: 'workspace',
      icon: null,
      transport: 'http',
      target: 'https://files.example.com/mcp',
      auth: 'oauth',
      enabled: true,
      keyFields: [],
      connections: [],
    },
    {
      id: 'drive',
      title: 'Google Drive',
      plugin: 'google-drive',
      icon: null,
      transport: 'http',
      target: 'https://google.maru.chaeyn.com/mcp/drive',
      auth: 'oauth',
      enabled: true,
      keyFields: [],
      connections: [
        connection('drive', 'school', {
          isDefault: true,
          account: 'school@example.com',
          tools: [
            tool('drive_search_files', 'read', 'Search Drive for files.'),
            tool('drive_share_file', 'write', 'Share a file.'),
          ],
        }),
      ],
    },
    {
      id: 'drive-mcp',
      title: 'Google Drive (Google MCP)',
      plugin: 'google-drive',
      icon: null,
      transport: 'http',
      target: 'https://drivemcp.googleapis.com/mcp/v1self',
      auth: 'oauth',
      enabled: true,
      keyFields: [],
      connections: [
        connection('drive-mcp', 'school', {
          isDefault: true,
          account: 'school@example.com',
          tools: [
            tool('search_files', 'read', 'Search Drive for files.'),
            tool('read_file_content', 'read', 'Read the text of a file.'),
            tool('trash_file', 'irreversible', 'Move a file to the trash.'),
          ],
        }),
      ],
    },
    {
      id: 'docs-mcp',
      title: 'Google Docs (Google MCP)',
      plugin: 'google-docs',
      icon: null,
      transport: 'http',
      target: 'https://docsmcp.googleapis.com/mcp/v1self',
      auth: 'oauth',
      enabled: true,
      keyFields: [],
      connections: [
        connection('docs-mcp', 'school', {
          isDefault: true,
          account: 'school@example.com',
          scopes: googleScopes(['drive.readonly', 'drive.file', 'documents.readonly', 'documents']),
          tools: [
            tool('read_doc', 'read', 'Read a Google Doc with comments and suggestions.'),
            tool('update_doc', 'write', 'Update a Google Doc.'),
          ],
        }),
      ],
    },
    {
      id: 'sheets-mcp',
      title: 'Google Sheets (Google MCP)',
      plugin: 'google-sheets',
      icon: null,
      transport: 'http',
      target: 'https://sheetsmcp.googleapis.com/mcp/v1self',
      auth: 'oauth',
      enabled: true,
      keyFields: [],
      connections: [
        connection('sheets-mcp', 'school', {
          isDefault: true,
          account: 'school@example.com',
          scopes: googleScopes([
            'drive.readonly',
            'drive.file',
            'spreadsheets.readonly',
            'spreadsheets',
          ]),
          tools: [
            tool('get_values', 'read', 'Read values from a range.'),
            tool('get_spreadsheet', 'read', 'Read a spreadsheet.'),
            tool('update_spreadsheet', 'write', 'Change a spreadsheet.'),
            tool('update_values', 'write', 'Write values to a range.'),
            tool('update_formulas', 'write', 'Write formulas to a range.'),
            tool('insert_dimension', 'write', 'Insert rows or columns.'),
            tool(
              'copy_sheet_to_another_spreadsheet',
              'write',
              'Copy a sheet to another spreadsheet.',
            ),
            tool('batch_clear_values', 'write', 'Clear values in ranges.'),
            tool('append_values', 'write', 'Append values to a range.'),
          ],
        }),
      ],
    },
    {
      id: 'slides-mcp',
      title: 'Google Slides (Google MCP)',
      plugin: 'google-slides',
      icon: null,
      transport: 'http',
      target: 'https://slidesmcp.googleapis.com/mcp/v1self',
      auth: 'oauth',
      enabled: true,
      keyFields: [],
      connections: [
        connection('slides-mcp', 'school', {
          isDefault: true,
          account: 'school@example.com',
          scopes: googleScopes([
            'drive.readonly',
            'drive.file',
            'presentations.readonly',
            'presentations',
          ]),
          tools: [
            tool('read_presentation', 'read', 'Read a presentation.'),
            tool('read_slide_page', 'read', 'Read one slide page.'),
            tool('read_slide_page_thumbnail', 'read', 'Get a slide page thumbnail URL.'),
            tool('update_presentation', 'write', 'Update a presentation.'),
          ],
        }),
      ],
    },
    {
      id: 'wiki',
      title: 'Team wiki',
      plugin: null,
      icon: WIKI_ICON,
      transport: 'http',
      target: 'https://wiki.example.com/mcp',
      auth: 'key',
      enabled: false,
      keyFields: [{ id: 'key', label: 'Key', secret: true }],
      connections: [connection('wiki', 'work', { isDefault: true, state: 'disabled' })],
    },
    {
      id: 'reminders',
      title: 'Reminders',
      plugin: 'reminders',
      icon: null,
      transport: 'stdio',
      target: 'reminders',
      auth: 'local',
      enabled: true,
      keyFields: [],
      connections: [],
    },
  ]
}

function catalogPlugin(
  id: string,
  title: string,
  summary: string,
  change: Partial<ServerCatalogPlugin> = {},
): ServerCatalogPlugin {
  return {
    id,
    title,
    summary,
    version: '1.0.0',
    installed: false,
    icon: id,
    image: null,
    category: 'more',
    developer: 'Classify',
    website: '',
    description: summary,
    recommended: false,
    parts: [],
    skills: [],
    connectors: [],
    ...change,
  }
}

const CATALOG: ServerCatalogPlugin[] = [
  catalogPlugin('notes', 'Notes', 'Search, create, and comment on pages.', {
    icon: 'notion',
    category: 'productivity',
    recommended: true,
    installed: true,
    website: 'https://example.com/notes',
    connectors: [{ id: 'notes', title: 'Notes', auth: 'oauth', keyFields: [] }],
  }),
  catalogPlugin('workspace', 'Mail, calendar, and files', 'Read mail, events, and files.', {
    category: 'productivity',
    installed: true,
    connectors: [
      { id: 'mail', title: 'Mail', auth: 'oauth', keyFields: [] },
      { id: 'files', title: 'Files', auth: 'oauth', keyFields: [] },
    ],
  }),
  catalogPlugin('chat', 'Team chat', 'Read channels and draft messages.', {
    icon: 'slack',
    category: 'communication',
    recommended: true,
    installed: true,
    connectors: [{ id: 'chat', title: 'Team chat', auth: 'oauth', keyFields: [] }],
  }),
  catalogPlugin('design', 'Design', 'Read files and frames, and post comments.', {
    icon: 'figma',
    category: 'design-media',
    recommended: true,
    installed: true,
    connectors: [
      {
        id: 'design',
        title: 'Design',
        auth: 'key',
        keyFields: [{ id: 'token', label: 'Personal access token', secret: true }],
      },
    ],
  }),
  catalogPlugin('figma', 'Figma', 'Read design files and leave comments. No design edits.', {
    icon: 'figma',
    category: 'design-media',
    recommended: true,
    website: 'https://www.figma.com',
    description:
      "Figma only allows approved apps to sign in with one click. Until Classify is approved, connect with a personal access token from Figma's settings. Reads files, frames, images, and comments and posts comments. Cannot edit a design.",
    connectors: [
      {
        id: 'figma-token',
        title: 'Figma (access token)',
        auth: 'key',
        keyFields: [{ id: 'token', label: 'Personal access token', secret: true }],
      },
    ],
  }),
  catalogPlugin('code', 'Code hosting', 'Issues, pull requests, and reviews.', {
    icon: 'github',
    category: 'developer',
    website: 'https://github.com',
    connectors: [
      {
        id: 'code',
        title: 'Code hosting',
        auth: 'key',
        keyFields: [{ id: 'token', label: 'Personal access token', secret: true }],
      },
    ],
  }),
  catalogPlugin('infra', 'Infrastructure', 'Zones, workers, and deployments.', {
    icon: 'cloudflare',
    category: 'developer',
    website: 'https://www.cloudflare.com',
  }),
  catalogPlugin('flow', 'Flow', 'Team work.', {
    category: 'productivity',
    description: 'Projects, tasks, posts, calendar, and wiki.',
    website: 'https://example.com/flow',
    connectors: [{ id: 'flow', title: 'Flow', auth: 'oauth', keyFields: [] }],
  }),
  catalogPlugin('gmail', 'Gmail', 'Mail.', {
    category: 'communication',
    description: 'Read mail and leave replies as drafts.',
    recommended: true,
    website: 'https://mail.google.com',
    skills: [{ name: 'gmail', description: 'Read mail and leave replies as drafts.' }],
    connectors: [
      { id: 'gmail', title: 'Gmail', auth: 'oauth', keyFields: [] },
      { id: 'gmail-mcp', title: 'Gmail (Google MCP)', auth: 'oauth', keyFields: [] },
    ],
  }),
  catalogPlugin('google-calendar', 'Google Calendar', 'Calendar.', {
    category: 'productivity',
    description: 'See the day and add events.',
    recommended: true,
    website: 'https://calendar.google.com',
    icon: 'google-calendar',
    connectors: [
      { id: 'calendar', title: 'Google Calendar', auth: 'oauth', keyFields: [] },
      { id: 'calendar-mcp', title: 'Google Calendar (Google MCP)', auth: 'oauth', keyFields: [] },
    ],
  }),
  catalogPlugin('google-drive', 'Google Drive', 'Files.', {
    category: 'productivity',
    description: 'Find, read, and share files.',
    recommended: true,
    installed: true,
    website: 'https://drive.google.com',
    icon: 'google-drive',
    connectors: [
      { id: 'drive', title: 'Google Drive', auth: 'oauth', keyFields: [] },
      { id: 'drive-mcp', title: 'Google Drive (Google MCP)', auth: 'oauth', keyFields: [] },
    ],
  }),
  catalogPlugin('google-docs', 'Google Docs', 'Documents.', {
    category: 'productivity',
    description:
      'Read and edit Google Docs documents, including comments, suggestions, text, styles, tables, and images.',
    recommended: true,
    website: 'https://docs.google.com',
    icon: 'google-docs',
    connectors: [
      { id: 'docs-mcp', title: 'Google Docs (Google MCP)', auth: 'oauth', keyFields: [] },
    ],
  }),
  catalogPlugin('google-sheets', 'Google Sheets', 'Spreadsheets.', {
    category: 'productivity',
    description:
      'Read and update Google Sheets spreadsheets, including values, formulas, rows, and sheets.',
    recommended: true,
    website: 'https://sheets.google.com',
    icon: 'google-sheets',
    connectors: [
      { id: 'sheets-mcp', title: 'Google Sheets (Google MCP)', auth: 'oauth', keyFields: [] },
    ],
  }),
  catalogPlugin('google-slides', 'Google Slides', 'Presentations.', {
    category: 'productivity',
    description: 'Read and update Google Slides presentations, pages, and slide content.',
    recommended: true,
    website: 'https://slides.google.com',
    icon: 'google-slides',
    connectors: [
      { id: 'slides-mcp', title: 'Google Slides (Google MCP)', auth: 'oauth', keyFields: [] },
    ],
  }),
  catalogPlugin('icloud', 'iCloud', 'iCloud Mail, Calendar, Reminders, and Contacts.', {
    category: 'productivity',
    description:
      'Read iCloud Mail, read and change Calendar events and Reminders, and search Contacts.',
    website: 'https://example.com/icloud',
    parts: [
      { id: 'mail', title: 'Mail', icon: 'icloud-mail' },
      { id: 'calendar', title: 'Calendar', icon: 'icloud-calendar' },
      { id: 'reminders', title: 'Reminders', icon: 'icloud-reminders' },
      { id: 'contacts', title: 'Contacts', icon: 'icloud-contacts' },
    ],
    connectors: [
      {
        id: 'icloud',
        title: 'iCloud',
        auth: 'key',
        keyFields: [
          { id: 'apple-id', label: 'Apple ID email', secret: false },
          { id: 'app-password', label: 'App-specific password', secret: true },
        ],
      },
      {
        id: 'icloud-mac',
        title: 'iCloud on a Mac',
        auth: 'key',
        keyFields: [{ id: 'mac', label: 'Mac', secret: false }],
      },
    ],
  }),
  catalogPlugin('iphone', 'iPhone', 'Read and operate a real iPhone.', {
    category: 'productivity',
    description:
      'Read the screen of a real iPhone, tap, type, scroll, and open apps, through the Mac the iPhone plugs into.',
    website: 'https://example.com/iphone',
    connectors: [
      {
        id: 'iphone',
        title: 'iPhone',
        auth: 'key',
        keyFields: [{ id: 'host', label: 'Computer the iPhone plugs into', secret: false }],
      },
    ],
  }),
  catalogPlugin('reminders', 'Reminders', 'Lists that stay on this computer.', {
    category: 'this-mac',
    installed: true,
    connectors: [{ id: 'reminders', title: 'Reminders', auth: 'local', keyFields: [] }],
  }),
]

const ICLOUD_TOOLS = (
  [
    ['icloud_mail_list_mailboxes', 'read', 'List mailboxes.'],
    ['icloud_mail_list_messages', 'read', 'List messages in a mailbox.'],
    ['icloud_mail_get_message', 'read', 'Read one message.'],
    ['icloud_mail_mark', 'write', 'Mark a message read, unread, or flagged.'],
    ['icloud_mail_move', 'write', 'Move a message to another mailbox.'],
    ['icloud_mail_delete', 'irreversible', 'Delete a message.'],
    ['icloud_mail_create_draft', 'write', 'Save a draft.'],
    ['icloud_mail_send', 'send', 'Send a message.'],
    ['icloud_calendar_list_calendars', 'read', 'List calendars.'],
    ['icloud_calendar_list_events', 'read', 'List the events of a day or range.'],
    ['icloud_calendar_get_event', 'read', 'Read one event.'],
    ['icloud_calendar_create_event', 'write', 'Add an event.'],
    ['icloud_calendar_update_event', 'write', 'Change an event.'],
    ['icloud_calendar_delete_event', 'irreversible', 'Delete an event.'],
    ['icloud_reminders_list_lists', 'read', 'List reminder lists.'],
    ['icloud_reminders_list', 'read', 'List reminders.'],
    ['icloud_reminders_create', 'write', 'Add a reminder.'],
    ['icloud_reminders_complete', 'write', 'Complete a reminder.'],
    ['icloud_contacts_search', 'read', 'Search contacts.'],
    ['icloud_contacts_get', 'read', 'Read one contact.'],
    ['icloud_contacts_create', 'write', 'Add a contact.'],
    ['icloud_contacts_update', 'write', 'Change a contact.'],
    ['icloud_contacts_delete', 'irreversible', 'Delete a contact.'],
  ] as const
).map(([name, effect, description]) => tool(name, effect, description))

const FAKE_IPHONE_ACCESS =
  'The iPhone on Test Mac is ready by USB. Wi-Fi is not set up yet, so it works only by cable. Keep it plugged into Test Mac and test the connection again.'

const FAKE_MAC_ACCESS =
  'On Test Mac: Calendar allowed, Reminders allowed, Contacts denied, Mail allowed. To allow Contacts, open System Settings → Privacy & Security → Contacts, and turn on Classify.'

const DEMO_CONNECTED = new Set(['notes', 'mail', 'chat', 'drive'])

function demoSeed(): ServerConnector[] {
  return seed()
    .filter((connector) => DEMO_CONNECTED.has(connector.id))
    .map((connector) => {
      const second =
        connector.id === 'notes' || connector.id === 'mail'
          ? connection(connector.id, 'personal', {
              account: 'alex.personal@example.com',
              tools: [tool('search', 'read', 'Search and read.')],
            })
          : null
      const own = connector.connections
        .filter((item) => item.label !== 'personal')
        .map((item) => ({
          ...item,
          state: 'connected' as const,
          detail: null,
          lastError: null,
          account: 'alex@example.com',
        }))
      return { ...connector, connections: second ? [...own, second] : own }
    })
}

export function createFakeConnectors(
  options: { demo?: boolean; empty?: boolean; registrationRefused?: boolean } = {},
): ServerConnectorsApi {
  const shown = (id: string) => googleMcpEnabled() || !isGoogleMcpConnector(id)
  let connectors = (options.demo === true ? demoSeed() : seed())
    .filter((connector) => shown(connector.id))
    .map((connector) => (options.empty === true ? { ...connector, connections: [] } : connector))
  let catalog = CATALOG.map((plugin) => ({
    ...plugin,
    connectors:
      plugin.id === 'figma' && options.registrationRefused === true
        ? [
            { id: 'figma', title: 'Figma', auth: 'oauth' as const, keyFields: [] },
            ...plugin.connectors.map((connector) => ({
              ...connector,
              keyFields: [...connector.keyFields],
            })),
          ]
        : plugin.connectors.filter((connector) => shown(connector.id)),
  }))
  const listeners = new Set<(snapshot: ServerConnectorsSnapshot) => void>()
  const snapshot = (): ServerConnectorsSnapshot => ({ state: 'ready', connectors })
  const emit = () => {
    for (const listener of listeners) listener(snapshot())
  }
  const ok = (message: string): ServerConnectorResult => {
    emit()
    return { ok: true, message }
  }
  const mapConnection = (
    id: string,
    change: (item: ServerConnection) => ServerConnection | null,
  ) => {
    connectors = connectors.map((connector) => ({
      ...connector,
      connections: connector.connections.flatMap((item) => {
        if (item.id !== id) return [item]
        const next = change(item)
        return next ? [next] : []
      }),
    }))
  }
  return {
    snapshot: async () => snapshot(),
    catalog: async (query) => {
      const text = query.trim().toLowerCase()
      return {
        ok: true,
        plugins: catalog.filter((plugin) => {
          if (!text) return true
          const skills = plugin.skills.flatMap((skill) => [skill.name, skill.description])
          return [plugin.title, plugin.summary, plugin.description, ...skills]
            .join('\n')
            .toLowerCase()
            .includes(text)
        }),
      }
    },
    install: async (id) => {
      catalog = catalog.map((plugin) =>
        plugin.id === id ? { ...plugin, installed: true } : plugin,
      )
      const plugin = catalog.find((item) => item.id === id)
      connectors = [
        ...connectors,
        {
          id,
          title: plugin?.title ?? id,
          plugin: id,
          icon: null,
          transport: 'http',
          target: `https://${id}.example.com/mcp`,
          auth: 'oauth',
          enabled: true,
          keyFields: [],
          connections: [],
        },
      ]
      return ok(`Installed ${plugin?.title ?? id}.`)
    },
    add: async (input) => {
      connectors = [
        ...connectors,
        {
          id: input.id,
          title: input.title,
          plugin: null,
          icon: null,
          transport: input.target.transport,
          target:
            input.target.transport === 'http'
              ? input.target.url
              : [input.target.command, ...input.target.args].join(' '),
          auth: input.auth,
          enabled: true,
          keyFields: input.keyFields.map((field) => ({
            id: field.id,
            label: field.label,
            secret: field.secret,
          })),
          connections: [],
        },
      ]
      return ok(`Added ${input.title}.`)
    },
    update: async (input) => {
      connectors = connectors.map((connector) =>
        connector.id !== input.id
          ? connector
          : {
              ...connector,
              enabled: input.enabled ?? connector.enabled,
              connections: connector.connections.map((item) => ({
                ...item,
                state:
                  input.enabled === undefined
                    ? item.state
                    : input.enabled
                      ? 'connected'
                      : 'disabled',
                tools: item.tools.map((entry) =>
                  entry.name === input.tool?.name
                    ? { ...entry, effect: input.tool.effect, chosen: true }
                    : entry,
                ),
              })),
            },
      )
      return ok('Saved.')
    },
    remove: async (id) => {
      connectors = connectors.filter((connector) => connector.id !== id)
      return ok('Removed.')
    },
    connect: async (input) => {
      const pace = (globalThis as { __classifyConnectPace?: string }).__classifyConnectPace
      if (pace === 'hang') return new Promise<ServerConnectorResult>(() => undefined)
      if (pace === 'fail') return { ok: false, error: 'Sign-in did not finish.' }
      if (pace === 'registration-refused' && input.connector === 'figma') {
        return {
          ok: false,
          registrationRefused: true,
          error: 'Figma only allows approved apps to sign in this way.',
        }
      }
      if (pace === 'needs-client' && input.clientId === undefined) {
        return { ok: false, needsClient: true, error: 'Gmail needs your own app.' }
      }
      catalog = catalog.map((plugin) =>
        plugin.id === input.plugin ? { ...plugin, installed: true } : plugin,
      )
      if (!connectors.some((connector) => connector.id === input.connector)) {
        const plugin = catalog.find((item) => item.id === input.plugin)
        const described = plugin?.connectors.find((item) => item.id === input.connector)
        connectors = [
          ...connectors,
          {
            id: input.connector,
            title: described?.title ?? plugin?.title ?? input.connector,
            plugin: input.plugin ?? plugin?.id ?? null,
            icon: null,
            transport: 'http',
            target: `https://${input.connector}.example.com/mcp`,
            auth: described?.auth ?? 'oauth',
            enabled: true,
            keyFields: described?.keyFields.map((field) => ({ ...field })) ?? [],
            connections: [],
          },
        ]
      }
      const id = input.connection ?? `${input.connector}-${input.label}`
      const exists = connectors.some((connector) =>
        connector.connections.some((item) => item.id === id),
      )
      if (exists)
        mapConnection(id, (item) => ({
          ...item,
          state: 'connected',
          detail: null,
          lastError: null,
        }))
      else
        connectors = connectors.map((connector) =>
          connector.id !== input.connector
            ? connector
            : {
                ...connector,
                connections: [
                  ...connector.connections,
                  connection(connector.id, input.label, {
                    id,
                    isDefault: connector.connections.length === 0,
                    ...(connector.id === 'icloud-mac' ? { detail: FAKE_MAC_ACCESS } : {}),
                    ...(connector.id === 'icloud-mac' || connector.id === 'icloud'
                      ? { tools: ICLOUD_TOOLS }
                      : {}),
                    ...(connector.id === 'iphone' ? { detail: FAKE_IPHONE_ACCESS } : {}),
                  }),
                ],
              },
        )
      return ok(`Signed in to ${input.connector}/${input.label}.`)
    },
    cancel: async () => undefined,
    updateConnection: async (input) => {
      if (input.default) {
        const owner = connectors.find((connector) =>
          connector.connections.some((item) => item.id === input.id),
        )
        connectors = connectors.map((connector) =>
          connector !== owner
            ? connector
            : {
                ...connector,
                connections: connector.connections.map((item) => ({
                  ...item,
                  isDefault: item.id === input.id,
                })),
              },
        )
      } else
        mapConnection(input.id, (item) => ({
          ...item,
          label: input.label ?? item.label,
          notes: input.notes ?? item.notes,
        }))
      return ok('Saved.')
    },
    signOut: async (id) => {
      mapConnection(id, () => null)
      return ok('Signed out.')
    },
    test: async (id) => {
      mapConnection(id, (item) => ({ ...item, state: 'connected', lastError: null }))
      return ok('Works.')
    },
    thisMac: async () => {
      const place = (globalThis as { __classifyThisMac?: string }).__classifyThisMac
      return place === 'none' ? null : { device: 'dev-test-mac', name: 'Test Mac' }
    },
    onChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
