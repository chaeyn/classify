import type { AppIcon } from '../shared/app-icon'

type DockIcon = {
  choose(icon: AppIcon): void
}

export function createDockIcon(deps: { apply(icon: AppIcon): void }): DockIcon {
  let chosen: AppIcon | null = null
  return {
    choose(icon) {
      if (icon === chosen) return
      chosen = icon
      deps.apply(icon)
    },
  }
}
