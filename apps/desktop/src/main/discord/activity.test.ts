import { describe, expect, it } from 'vitest'
import { presenceActivity, setActivityCommand } from './activity'

const OPENED = 1_700_000_000_000

describe('Discord activity payload', () => {
  it('uses the fixed lines, the app-open timer, and one GitHub button', () => {
    const activity = presenceActivity({ working: false, startedAt: OPENED })
    expect(activity).toEqual({
      details: 'Working with Classify Bots',
      state: 'Idle',
      timestamps: { start: OPENED },
      assets: { large_image: 'maru', large_text: 'Classify' },
      buttons: [{ label: 'Classify on GitHub', url: 'https://github.com/chaeyn/classify' }],
      instance: false,
    })
    expect(presenceActivity({ working: true, startedAt: OPENED }).state).toBe('Working')
    expect(Object.keys(activity).sort()).toEqual([
      'assets',
      'buttons',
      'details',
      'instance',
      'state',
      'timestamps',
    ])
  })

  it('clears with a null activity and never takes a bot name or message', () => {
    const command = setActivityCommand({ pid: 7, nonce: 'classify-1', activity: null })
    expect(command).toEqual({
      cmd: 'SET_ACTIVITY',
      nonce: 'classify-1',
      args: { pid: 7, activity: null },
    })
    const encoded = JSON.stringify(
      setActivityCommand({
        pid: 7,
        nonce: 'classify-2',
        activity: presenceActivity({ working: true, startedAt: OPENED }),
      }),
    )
    expect(encoded).not.toContain('Nimbus')
    expect(encoded).not.toContain('secret message body')
  })
})
