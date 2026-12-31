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
      ingressToContextReadyMs: 7,
      contextReadyToStreamCallMs: 1,
      ackToFirstAnswerMs: 15,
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

  it('maps the renderer client key to the request id and joins the matching latency push', async () => {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    server.createBot('chief', 'Chief')
    server.features = [
      'hello',
      'app.version',
      'features.report',
      'bot.list',
      'bot.create',
      'conversation.send',
      'conversation.read',
      SEND_LATENCY_FEATURE,
    ]
    const keys = testDevice()
    const device = server.addDevice(keys.publicKey)
    const pushes: AssistantPush[] = []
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
      sendLatency: true,
    })
    const sessionKey = 'agent:chief:main'
    await until(() => client.roster().bots.some((bot) => bot.id === 'chief'))
    await chat.openSession(sessionKey)
    const sent = await chat.send({
      sessionKey,
      text: '안녕하세요',
      attachments: [],
      clientKey: 'client-key-1',
    })
    expect(sent.ok).toBe(true)
    const request = server.requests.find((item) => item.method === 'conversation.send')
    expect((request?.params as { id?: string } | undefined)?.id).toBe('client-key-1')
    server.emitSendLatency({
      request: 'client-key-1',
      ingressToContextReadyMs: 6,
      contextReadyToStreamCallMs: 1,
    })
    await until(() => pushes.some((push) => push.type === 'send-latency'))
    expect(pushes.find((push) => push.type === 'send-latency')).toEqual({
      type: 'send-latency',
      data: {
        request: 'client-key-1',
        ingressToContextReadyMs: 6,
        contextReadyToStreamCallMs: 1,
      },
    })
  })
})
