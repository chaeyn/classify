export const NOTICE_AVATAR_CHANNELS = {
  drawn: 'notice-avatar:drawn',
} as const

export const NOTICE_AVATAR_PNG_MAX = 1024 * 1024

export type NoticeAvatarBridge = {
  drawn(botId: string, key: string, png: string): Promise<void>
}
