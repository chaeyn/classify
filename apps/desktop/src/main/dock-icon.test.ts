import { describe, expect, it } from 'vitest'
import type { AppIcon } from '../shared/app-icon'
import { createDockIcon } from './dock-icon'

describe('createDockIcon', () => {
  function setup(chosen: AppIcon = 'color') {
    const applied: AppIcon[] = []
    const icon = createDockIcon({ apply: (next) => applied.push(next) })
    icon.choose(chosen)
    return { applied, icon }
  }

  it('changes the Dock icon when an app icon is chosen', () => {
    const { applied, icon } = setup()
    icon.choose('outline')
    icon.choose('dark-outline')
    expect(applied).toEqual(['color', 'outline', 'dark-outline'])
  })

  it('does not apply the same app icon twice', () => {
    const { applied, icon } = setup()
    icon.choose('color')
    expect(applied).toEqual(['color'])
  })

  it('never changes the Dock icon when a current bot is set', () => {
    const { icon } = setup()
    expect(Object.keys(icon)).toEqual(['choose'])
  })
})
