import type { BotAppearanceApi } from '../../shared/bot-appearance'
import type { AssistantApi } from '../../shared/assistant'
import type { ClassifyBridge } from '../../shared/bridge'
import type { ConnectionApi } from '../../shared/connection'
import type { WorkersApi } from '../../shared/jobs'
import type { MemoryApi } from '../../shared/memory'
import type { ServerConnectorsApi } from '../../shared/server-connectors'
import type { ServerSettingsApi } from '../../shared/server-settings'
import type { SubscriptionsApi } from '../../shared/subscriptions'
import type { TaskModelsApi } from '../../shared/task-models'
import {
  createDefaultWorkspaceLayout,
  WORKSPACE_LAYOUT_VERSION,
  type LayoutNode,
  type WorkspaceLayoutApi,
  type WorkspaceLayoutDocument,
} from '../../shared/workspace-layout'
import { botAppearanceStore, createFakeBotAppearanceApi } from './botAppearance'
import { startClientPrefs } from './clientPrefs'

export type ResolvedEnvironment = {
  api: AssistantApi
  platform: string
  versions: ClassifyBridge['versions'] | null
  hasApprovals: boolean
  connection: ConnectionApi | null
  memory: MemoryApi | null
  workers: WorkersApi | null
  subscriptions: SubscriptionsApi | null
  serverSettings: ServerSettingsApi | null
  taskModels: TaskModelsApi | null
  serverConnectors: ServerConnectorsApi | null
  botAppearance: BotAppearanceApi
  workspaceLayout: WorkspaceLayoutApi
}

function createSavedTabsLayout(): WorkspaceLayoutDocument {
  const tree: LayoutNode = {
    type: 'split',
    id: 'split-saved-tabs',
    direction: 'row',
    children: [
      { type: 'pane', id: 'chat-1', kind: 'chat', ref: null },
      {
        type: 'tabs',
        id: 'tabs-saved',
        tabs: [
          { type: 'pane', id: 'doc-saved-1', kind: 'artifact', ref: 'doc:saved-brief' },
          { type: 'pane', id: 'doc-saved-2', kind: 'artifact', ref: 'list' },
        ],
        activeId: 'doc-saved-1',
      },
    ],
    sizes: [0.5, 0.5],
  }
  return {
    ...createDefaultWorkspaceLayout(tree),
    focusedPaneId: 'doc-saved-1',
  }
}

function createFakeWorkspaceLayoutApi(layoutKind: string | null): WorkspaceLayoutApi {
  let document: WorkspaceLayoutDocument =
    layoutKind === 'saved-tabs' ? createSavedTabsLayout() : createDefaultWorkspaceLayout()
  return {
    get: async () => ({ document, notice: null }),
    set: async (patch) => {
      document = {
        ...document,
        version: WORKSPACE_LAYOUT_VERSION,
        tree: patch.tree,
        focusedPaneId: patch.focusedPaneId,
        maximizedPaneId: patch.maximizedPaneId,
        poppedOut: patch.poppedOut,
        paneZooms: patch.paneZooms,
      }
      return document
    },
  }
}

export async function resolveEnvironment(): Promise<ResolvedEnvironment> {
  const bridge = (window as { classify?: ClassifyBridge }).classify
  const query = new URLSearchParams(window.location.search)
  const fakeMode = query.get('fake')
  const demo = fakeMode === 'demo'
  const wantsFake = fakeMode === '1' || demo
  const fakeDshValue = query.get('fakeDsh')
  const fakeDsh =
    fakeDshValue === 'ready' ||
    fakeDshValue === 'missing' ||
    fakeDshValue === 'no-account' ||
    fakeDshValue === 'default' ||
    fakeDshValue === 'no-models'
      ? fakeDshValue
      : undefined
  const hasApprovals = bridge?.approvals !== undefined
  if (bridge?.assistant && !wantsFake) {
    botAppearanceStore.use(bridge.botAppearance)
    if (bridge.clientPrefs) startClientPrefs(bridge.clientPrefs)
    return {
      api: bridge.assistant,
      platform: bridge.platform,
      versions: bridge.versions,
      hasApprovals,
      connection: bridge.connection,
      memory: bridge.memory,
      workers: bridge.workers,
      subscriptions: bridge.subscriptions,
      serverSettings: bridge.serverSettings,
      serverConnectors: bridge.serverConnectors,
      taskModels: bridge.taskModels ?? null,
      botAppearance: bridge.botAppearance,
      workspaceLayout: bridge.workspaceLayout,
    }
  }
  const [
    { createFakeAssistant },
    { createFakeMemory, fakeMemoryVariantOf },
    { createFakeJobs },
    { createFakeSubscriptions, fakeSignInOf, fakeSubscriptionSetOf },
    { createFakeConnectors },
    { createFakeConnection, fakeConnectionState, fakeServerStatus },
    { createFakeServerSettings },
    { createFakeTaskModels },
  ] = await Promise.all([
    import('./fake'),
    import('./fakeMemory'),
    import('./fakeJobs'),
    import('./fakeSubscriptions'),
    import('./fakeConnectors'),
    import('./fakeConnection'),
    import('./fakeServerSettings'),
    import('./fakeTaskModels'),
  ])
  const fakeTaskModels = createFakeTaskModels(query.get('fakeTaskModels'))
  const botAppearance = createFakeBotAppearanceApi()
  botAppearanceStore.use(botAppearance)
  if (query.get('fakeTeam') === '1') {
    const [{ setFakeApprovals }, { fakeSeatApprovals }] = await Promise.all([
      import('../approvals/approvalsSource'),
      import('./fakeApprovals'),
    ])
    setFakeApprovals(fakeSeatApprovals())
  }
  const fakeElicitation = query.get('fakeElicitation')
  if (fakeElicitation !== null) {
    const [{ setFakeElicitations }, { fakeSeatElicitations }] = await Promise.all([
      import('../elicitations/elicitationsSource'),
      import('./fakeElicitations'),
    ])
    setFakeElicitations(fakeSeatElicitations(fakeElicitation))
  }
  const fakeLayout = query.get('fakeLayout')
  if (fakeLayout === 'saved-tabs') {
    const { getDocumentsMemory } = await import('../artifacts/client')
    getDocumentsMemory().seed([
      {
        id: 'saved-brief',
        title: 'Launch brief',
        body: '# Launch brief\n\nRestored tabs stay collapsed until opened.',
      },
    ])
  }
  return {
    api: createFakeAssistant({
      demo,
      empty: query.get('fakeEmpty') === '1',
      longThread: Number(query.get('fakeLong')) || 0,
      importedHistory: query.get('fakeImported') === '1',
      longRoutines: query.get('fakeLongRoutines') === '1',
      olderPaging: query.get('fakeOlder') === '1',
      teamThread: query.get('fakeTeam') === '1' || query.get('fakeTeam') === 'crowd',
      teamBotMentions: query.get('fakeTeamBotMentions') === '1',
      teamMemoryRow: query.get('fakeTeamMemoryRow') === '1',
      teamRoutingRow: query.get('fakeTeamRoutingRow') === '1',
      teamCrowd: query.get('fakeTeam') === 'crowd',
      teamClassify: query.get('fakeTeamClassify') === '1',
      teamOrigin: query.get('fakeTeamOrigin') === '1',
      teamModels: (['mixed', 'no-seats'] as const).find(
        (kind) => kind === query.get('fakeTeamModels'),
      ),
      teamDraft: query.get('fakeTeamDraft') === '1',
      teamPaused: query.get('fakeTeamPaused') === '1',
      teamImages: query.get('fakeTeam') === 'images',
      teamImageBase: query.get('fakeImageBase') ?? undefined,
      teamImageDir: query.get('fakeImageDir') ?? undefined,
      teamImageCount:
        query.get('fakeImageCount') === null ? undefined : Number(query.get('fakeImageCount')),
      serverBot: query.get('fakeServer') === '1',
      rosterCached: query.get('fakeRosterCached') === '1',
      workSteps: query.get('fakeWork') === '1',
      usageLimit: query.get('fakeUsageLimit') === '1',
      wideReply: query.get('fakeWide') === '1',
      visualizeReply: query.get('fakeVisualize') === '1',
      codeBlocks: query.get('fakeCodeBlocks') === '1',
      lineBreaks: query.get('fakeLines') === '1',
      newerKind: query.get('fakeNewer') === '1',
      filePosts: query.get('fakeFiles') === '1',
      imageGroups: query.get('fakeImageGroups') === '1',
      quietTurns: query.get('fakeQuiet') === '1',
      workerQuiet: query.get('fakeWorkerQuiet') === '1',
      fileReply: query.get('fakeFileReply') === '1',
      soulChange: query.get('fakeSoul') === '1',
      catchUp: query.get('fakeCatchUp') !== null,
      replySuggest: query.get('fakeReplySuggest') !== null,
      handoff: (['one', 'two', 'auto', 'counting', 'keep'] as const).find(
        (kind) => kind === query.get('fakeHandoff'),
      ),
      choiceAfterMessage: query.get('fakeChoiceAfterMessage') === '1',
      callRecap: query.get('fakeCall') === 'recap',
      teamCallRecap: query.get('fakeCall') === 'team-recap',
      designCard: query.get('fakeDesign') === '1',
      uuidBots: query.get('fakeUuidBots') === '1',
      queued: query.get('fakeQueue') === '1',
      failedSend: (['retryable', 'fatal'] as const).find(
        (kind) => kind === query.get('fakeFailedSend'),
      ),
      terminalWait: query.get('fakeTerminalWait') === '1',
      searchSuggestions: query.get('fakeSuggestions') === '1',
      exchange: (['live', 'ending'] as const).find((kind) => kind === query.get('fakeExchange')),
      comments: query.get('fakeComments') === '1',
      defaultModelRef: () => fakeTaskModels.currentDefaultRef(),
      botModel: ((value): 'tier' | 'overrides' | undefined =>
        value === 'tier' || value === 'overrides' ? value : undefined)(query.get('fakeBotModel')),
      serverModels: ((value): 'signed-out' | 'failed' | undefined =>
        value === 'signed-out' || value === 'failed' ? value : undefined)(
        query.get('fakeServerModels'),
      ),
      server: fakeServerStatus(query),
    }),
    platform: bridge?.platform ?? (navigator.userAgent.includes('Mac') ? 'darwin' : 'linux'),
    versions: bridge?.versions ?? null,
    hasApprovals,
    connection: createFakeConnection(fakeConnectionState(query)),
    memory: createFakeMemory(fakeMemoryVariantOf(query.get('fakeMemory'))),
    workers: createFakeJobs({
      serverBot: query.get('fakeServer') === '1',
      demo,
      empty: query.get('fakeChoiceAfterMessage') === '1',
      teamWorkers: query.get('fakeTeamWorkers') === '1',
      ...(fakeDsh === undefined ? {} : { dsh: fakeDsh }),
    }),
    subscriptions: createFakeSubscriptions({
      set: fakeSubscriptionSetOf(demo ? 'demo' : query.get('fakeSubscriptions')),
      signIn: fakeSignInOf(query.get('fakeSignIn')),
    }),
    serverSettings: query.get('fakeServerSettings') === '1' ? createFakeServerSettings() : null,
    taskModels: fakeTaskModels.api,
    serverConnectors:
      query.get('fakeServer') === '1' || query.get('fakeConnectors') !== null || demo
        ? createFakeConnectors({
            demo,
            empty: query.get('fakeConnectors') === 'empty',
            ...(query.get('fakeConnectors') === 'registration-refused'
              ? { registrationRefused: true }
              : {}),
          })
        : null,
    botAppearance,
    workspaceLayout: createFakeWorkspaceLayoutApi(fakeLayout),
  }
}
