import type { TeamPlan } from '@chaeyn/classify-protocol'
import type { Message } from '../../shared/assistant'

export type ActiveTeamPlan = { readonly postId: string; readonly plan: TeamPlan }

export function activeTeamPlan(messages: readonly Message[]): ActiveTeamPlan | null {
  let newest: { postId: string; plan: TeamPlan; timestamp: number; index: number } | null = null
  for (const [index, message] of messages.entries()) {
    const plan = message.teamPlan
    if (!plan || (plan.state !== 'running' && plan.state !== 'paused')) continue
    if (
      newest === null ||
      message.timestamp > newest.timestamp ||
      (message.timestamp === newest.timestamp && index > newest.index)
    ) {
      newest = { postId: message.id, plan, timestamp: message.timestamp, index }
    }
  }
  return newest ? { postId: newest.postId, plan: newest.plan } : null
}
