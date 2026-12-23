import type { ShellExec } from '@chaeyn/classify-runner'
import type { Message, Turn } from '@chaeyn/classify-protocol'
import {
  OLD_MAIN_COMMANDS,
  type MainDeviceOutcome,
  type MainDeviceTally,
  type OldMainAction,
  type OldMainResult,
  type OldMainWay,
} from '../../shared/server-devices'
import { SERVER_DIR } from '../setup/server-install'
import type { ServerSettingsSource } from './settings'

const TEST_MESSAGE = 'Classify moved to a new main device. Reply with one short sentence.'

const TERMINAL = new Set<Turn['state']>(['done', 'error', 'stopped', 'interrupted'])

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function readTally(
  source: Pick<ServerSettingsSource, 'call'>,
): Promise<MainDeviceOutcome<{ tally: MainDeviceTally }>> {
  try {
    const [roster, routines, skills] = await Promise.all([
      source.call('bot.list', {}),
      source.call('routine.list', {}),
      source.call('skill.list', {}),
    ])
    return {
      ok: true,
      tally: {
        bots: roster.bots.map((bot) => ({ id: bot.id, name: bot.name })),
        conversations: roster.conversations.length,
        routines: routines.routines.length,
        skills: skills.skills.length,
      },
    }
  } catch (error) {
    return { ok: false, error: errorText(error) }
  }
}

type TestMessageDeps = {
  source: Pick<ServerSettingsSource, 'call'>
  newId: () => string
  pollMs: number
  waitMs: number
  sleep?: (ms: number) => Promise<void>
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function replyOf(messages: readonly Message[], turn: string): string | null {
  const reply = messages.findLast(
    (message) => message.kind === 'assistant' && message.turn === turn && message.post === 'reply',
  )
  return reply?.kind === 'assistant' ? reply.text : null
}

export async function sendTestMessage(
  deps: TestMessageDeps,
  bot: string,
): Promise<MainDeviceOutcome<{ reply: string }>> {
  const sleep = deps.sleep ?? pause
  try {
    const roster = await deps.source.call('bot.list', {})
    const conversation = roster.conversations.find(
      (entry) => entry.bot === bot && entry.kind === 'main',
    )
    if (!conversation) return { ok: false, error: 'This bot has no conversation to test.' }
    const sent = await deps.source.call('conversation.send', {
      conversation: conversation.id,
      id: deps.newId(),
      text: TEST_MESSAGE,
    })
    for (let waited = 0; waited <= deps.waitMs; waited += deps.pollMs) {
      const read = await deps.source.call('conversation.read', {
        conversation: conversation.id,
        limit: 50,
      })
      const turn = read.turns.find((entry) => entry.id === sent.turn)
      if (turn && TERMINAL.has(turn.state)) {
        const reply = replyOf(read.messages, sent.turn)
        if (reply !== null) return { ok: true, reply }
        return { ok: false, error: `The bot did not reply (${turn.status ?? turn.state}).` }
      }
      await sleep(deps.pollMs)
    }
    return { ok: false, error: 'The bot did not reply in time. Check the conversation later.' }
  } catch (error) {
    return { ok: false, error: errorText(error) }
  }
}

function oldMainCommand(action: OldMainAction): string {
  return OLD_MAIN_COMMANDS[action]
}

export function oldMainScript(action: OldMainAction): string {
  return `"${SERVER_DIR}/bin/maru" ${OLD_MAIN_COMMANDS[action].slice('classify '.length)} --yes 2>&1`
}

export async function runOldMain(
  way: OldMainWay,
  action: OldMainAction,
  exec: (way: Exclude<OldMainWay, { kind: 'manual' }>) => ShellExec,
): Promise<OldMainResult> {
  const command = oldMainCommand(action)
  if (way.kind === 'manual') return { state: 'manual', command }
  const result = await exec(way)(oldMainScript(action))
  if (result.ok) return { state: 'done' }
  const said = result.stdout.trim().split('\n').at(-1)
  return { state: 'failed', error: said ? `${result.problem} ${said}` : result.problem, command }
}
