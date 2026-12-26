import type { Agent } from '@chaeyn/classify-protocol'
import type { SubscriptionEngine } from '../../shared/subscriptions'

export function engineSignOutParams(
  engine: SubscriptionEngine,
  primaryId: string,
  agents: readonly Pick<Agent, 'device' | 'name' | 'connected'>[],
  newKey: () => string,
  accountId: string | undefined = undefined,
) {
  const others = agents
    .filter((agent) => agent.name === engine && agent.connected && agent.device !== primaryId)
    .map((agent) => agent.device)
  return {
    disconnects: [primaryId, ...others].map((device) => ({
      device,
      name: engine,
      key: newKey(),
    })),
    remove: { id: accountId ?? `engine:${engine}`, key: newKey() },
  }
}

export function engineRowVisibility(
  signedIn: boolean | null | undefined,
  quiet: 'out' | 'hidden' | undefined,
): 'hidden' | 'signed-in' | 'signed-out' {
  if (quiet === 'hidden') return 'hidden'
  if (quiet === 'out') return 'signed-out'
  return signedIn === true ? 'signed-in' : 'signed-out'
}
