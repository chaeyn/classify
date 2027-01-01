export const SEND_LATENCY_ENABLED_CHANNEL = 'classify:send-latency-enabled'

export function sendLatencyFromEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  return env['CLASSIFY_SEND_LATENCY'] === '1'
}
