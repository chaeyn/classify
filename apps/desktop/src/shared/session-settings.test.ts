import { afterEach, describe, expect, it } from 'vitest'
import { setCurrentLanguage } from './i18n'
import {
  applicableOverrides,
  controlAccess,
  permissionItems,
  thinkingLabel,
  type ControlsView,
} from './session-settings'

describe('controlAccess', () => {
  it('allows every control only while Classify Server is connected', () => {
    expect(controlAccess(true)).toEqual({
      model: { ok: true },
      thinking: { ok: true },
      permission: { ok: true },
      fullAccess: { ok: true },
    })
    expect(controlAccess(false).permission).toEqual({
      ok: false,
      reason: 'Connect to Classify Server to change this.',
    })
  })
})

describe('applicableOverrides', () => {
  const view: ControlsView = {
    models: [
      { ref: 'acme/a', name: 'A', unavailable: null, thinkingLevels: [], thinkingDefault: null },
      {
        ref: 'acme/b',
        name: 'B',
        unavailable: 'No credentials',
        thinkingLevels: [],
        thinkingDefault: null,
      },
    ],
    settings: { model: null, thinkingLevel: null, permissionMode: null },
    defaults: {
      model: 'acme/a',
      thinkingLevel: 'low',
      thinkingLevels: [
        { id: 'low', label: 'low' },
        { id: 'high', label: 'high' },
      ],
      permissionMode: null,
    },
  }

  it('drops defaults the server cannot apply, and every default while offline', () => {
    const access = controlAccess(true)
    expect(
      applicableOverrides(
        { model: 'acme/b', thinkingLevel: 'max', permissionMode: 'full' },
        view,
        access,
      ),
    ).toEqual({ model: null, thinkingLevel: null, permissionMode: 'full' })
    expect(
      applicableOverrides(
        { model: 'acme/a', thinkingLevel: 'high', permissionMode: 'guarded' },
        view,
        controlAccess(false),
      ),
    ).toEqual({ model: null, thinkingLevel: null, permissionMode: null })
    expect(
      applicableOverrides(
        { model: 'acme/a', thinkingLevel: 'high', permissionMode: 'guarded' },
        view,
        access,
      ),
    ).toEqual({ model: 'acme/a', thinkingLevel: 'high', permissionMode: 'guarded' })
  })
})

it('labels thinking levels for people', () => {
  expect(thinkingLabel('xhigh')).toBe('Extra high')
  expect(thinkingLabel('medium')).toBe('Medium')
})

describe('in Korean', () => {
  afterEach(() => setCurrentLanguage('en'))

  it('keeps thinking levels in English and localizes permission modes', () => {
    setCurrentLanguage('ko', ['ko-KR'])
    expect(['low', 'medium', 'high', 'xhigh'].map(thinkingLabel)).toEqual([
      'Low',
      'Medium',
      'High',
      'Extra high',
    ])
    expect(thinkingLabel('custom')).toBe('Custom')
    expect(permissionItems('guarded', { ok: true })[0]?.label).toBe('기본값 (먼저 묻기)')
    expect(controlAccess(false).model).toEqual({
      ok: false,
      reason: '바꾸려면 Classify Server에 연결하세요.',
    })
  })
})
