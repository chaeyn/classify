const DISCORD_DETAILS = 'Working with Classify Bots'
const DISCORD_STATE_IDLE = 'Idle'
const DISCORD_STATE_WORKING = 'Working'
const DISCORD_LARGE_IMAGE = 'maru'
const DISCORD_LARGE_TEXT = 'Classify'
const DISCORD_BUTTON_LABEL = 'Classify on GitHub'
const DISCORD_BUTTON_URL = 'https://github.com/chaeyn/classify'

export const DISCORD_UPDATE_INTERVAL_MS = 15_000

type DiscordActivity = {
  details: typeof DISCORD_DETAILS
  state: typeof DISCORD_STATE_IDLE | typeof DISCORD_STATE_WORKING
  timestamps: { start: number }
  assets: { large_image: typeof DISCORD_LARGE_IMAGE; large_text: typeof DISCORD_LARGE_TEXT }
  buttons: [{ label: typeof DISCORD_BUTTON_LABEL; url: typeof DISCORD_BUTTON_URL }]
  instance: false
}

export function presenceActivity(input: { working: boolean; startedAt: number }): DiscordActivity {
  return {
    details: DISCORD_DETAILS,
    state: input.working ? DISCORD_STATE_WORKING : DISCORD_STATE_IDLE,
    timestamps: { start: input.startedAt },
    assets: { large_image: DISCORD_LARGE_IMAGE, large_text: DISCORD_LARGE_TEXT },
    buttons: [{ label: DISCORD_BUTTON_LABEL, url: DISCORD_BUTTON_URL }],
    instance: false,
  }
}

export function setActivityCommand(input: {
  pid: number
  nonce: string
  activity: DiscordActivity | null
}): {
  cmd: 'SET_ACTIVITY'
  nonce: string
  args: { pid: number; activity: DiscordActivity | null }
} {
  return {
    cmd: 'SET_ACTIVITY',
    nonce: input.nonce,
    args: { pid: input.pid, activity: input.activity },
  }
}
