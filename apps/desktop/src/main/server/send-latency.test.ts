import { SEND_LATENCY_FEATURE, type EventFrame } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantPush } from '../../shared/assistant'
import { createServerAssistant, type ServerAssistant } from './assistant'
import { connectClassifyServer, type ClassifyServerClient } from './client'
import { FakeClassifyServer } from './fake-server'
import { testDevice } from './test-device'

const servers: FakeClassifyServer[] = []
const clients: ClassifyServerClient[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.stop()
  for (const server of servers.splice(0)) await server.close()
})

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

async function connect(server: FakeClassifyServer, pushes: AssistantPush[], forward: boolean) {
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  let chat: ServerAssistant | null = null
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: (text) => keys.sign(text),
    headers: () => undefined,
    onStatus: () => undefined,
    onRoster: () => undefined,
    onEvent: (frame: EventFrame) => chat?.apply(frame),
    delay: () => 5,
    sendLatency: true,
  })
  clients.push(client)
  chat = createServerAssistant({
    call: (method, params, answered) => client.call(method, params, answered),
    roster: () => client.roster(),
    emit: (push) => pushes.push(push),
    sendLatency: forward,
  })
  return client
}

describe('send latency over the desktop transport', () => {
  it('parses send.latency from the server and forwards it as a push only when enabled', async () => {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    server.features = ['hello', 'app.version', 'features.report', 'bot.list', SEND_LATENCY_FEATURE]
    const enabled: AssistantPush[] = []
    const disabled: AssistantPush[] = []
    const first = await connect(server, enabled, true)
    await connect(server, disabled, false)
    await until(
      () => server.requests.filter((request) => request.method === 'features.report').length === 2,
    )
    const report = server.requests.find(
      (request) =>
        request.method === 'features.report' &&
        (request.params as { events?: string[] }).events?.includes('send.latency'),
    )
    expect(report).toBeDefined()
    const data = {
      request: 'msg-1',
      ingressToAckMs: 2,
      ackToFirstAnswerMs: 15,
      composeSystemMs: 3,
      streamCallToFirstAnswerMs: 12,
      firstAnswerToStreamEndMs: 20,
      firstAnswerToOutboundMs: 1,
    }
    server.emitSendLatency(data)
    await until(() => enabled.some((push) => push.type === 'send-latency'))
    expect(enabled.find((push) => push.type === 'send-latency')).toEqual({
      type: 'send-latency',
      data,
    })
    expect(disabled.some((push) => push.type === 'send-latency')).toBe(false)
    expect(first.status()).toEqual({ kind: 'connected', features: server.features })
  })
})
