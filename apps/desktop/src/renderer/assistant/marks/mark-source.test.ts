import { describe, expect, it } from 'vitest'
import { APP_MARK_PATHS } from '../app-mark-paths'
import { markSource } from './mark-source'

const ICON = 'data:image/png;base64,iVBORw0KGgo='

describe('app mark source', () => {
  it('uses the app logo first, even when the server sent an icon', () => {
    expect(markSource('icloud')).toMatchObject({ kind: 'logo', id: 'icloud' })
    expect(markSource('gmail', ICON)).toMatchObject({ kind: 'logo', id: 'gmail' })
  })

  it('falls back to the provider brand for an app with no logo of its own', () => {
    expect(markSource('iphone')).toMatchObject({ kind: 'brand', id: 'apple' })
    expect(markSource('mac')).toMatchObject({ kind: 'brand', id: 'apple' })
    expect(markSource('icloud-mail')).toMatchObject({ kind: 'brand', id: 'apple' })
    expect(markSource('icloud-contacts', ICON)).toMatchObject({ kind: 'brand', id: 'apple' })
    expect(markSource('google-tasks')).toMatchObject({ kind: 'brand', id: 'google' })
    expect(markSource('gmail-mcp')).toMatchObject({ kind: 'brand', id: 'google' })
  })

  it('uses the product logo for Docs, Sheets, and Slides', () => {
    expect(markSource('google-docs')).toMatchObject({ kind: 'logo', id: 'google-docs' })
    expect(markSource('google-sheets')).toMatchObject({ kind: 'logo', id: 'google-sheets' })
    expect(markSource('google-slides')).toMatchObject({ kind: 'logo', id: 'google-slides' })
  })

  it('uses the icon the server fetched before a line drawing or a letter', () => {
    expect(markSource('notes', ICON)).toEqual({ kind: 'image', src: ICON })
    expect(markSource('team-wiki', ICON)).toEqual({ kind: 'image', src: ICON })
  })

  it('draws a line icon, then a letter, when nothing else is found', () => {
    expect(markSource('notes')).toEqual({ kind: 'paths', paths: APP_MARK_PATHS.notes })
    expect(markSource('team-wiki')).toEqual({ kind: 'letter', letter: 'T' })
    expect(markSource('constructor')).toEqual({ kind: 'letter', letter: 'C' })
    expect(markSource('--')).toEqual({ kind: 'letter', letter: '?' })
  })

  it('keeps a line drawing only for an id no logo or brand covers', () => {
    for (const id of Object.keys(APP_MARK_PATHS)) {
      expect(markSource(id).kind, id).toBe('paths')
    }
  })
})
