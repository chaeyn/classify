export const APP_ICONS = ['color', 'outline', 'dark-outline'] as const
export type AppIcon = (typeof APP_ICONS)[number]

export function isAppIcon(value: unknown): value is AppIcon {
  return APP_ICONS.some((icon) => icon === value)
}

export const APP_ICON_CHANNEL = 'appearance:set-app-icon'
