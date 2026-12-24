import { describe, expect, it, vi } from 'vitest'
import type { TerminalDropInput } from '../../../shared/terminal-drop'
import { placeOnServer, serverDropTarget } from './serverDrop'

const INPUT: TerminalDropInput = { paths: ['/srv/note.txt'], files: [] }

describe('serverDropTarget', () => {
  it('places on this computer when the server is local or unset', () => {
    expect(serverDropTarget(null)).toEqual({ kind: 'here' })
    expect(serverDropTarget({ kind: 'address', url: 'ws://127.0.0.1:8787' })).toEqual({
      kind: 'here',
    })
    expect(serverDropTarget({ kind: 'address', url: 'ws://[::1]:8787' })).toEqual({ kind: 'here' })
  })

  it('uploads to the ssh host used to reach the server', () => {
    expect(serverDropTarget({ kind: 'ssh', host: 'test-box', port: 8787 })).toEqual({
      kind: 'ssh',
      host: 'test-box',
    })
  })

  it('refuses a server it cannot copy a file to', () => {
    expect(serverDropTarget({ kind: 'address', url: 'wss://classify.example.com' })).toEqual({
      error: 'Could not upload the file to the server.',
    })
  })
})

describe('placeOnServer', () => {
  it('asks main to upload when the server is an ssh host', async () => {
    const place = vi.fn(async () => ({ ok: true as const, text: '/srv/note.txt' }))
    const result = await placeOnServer(INPUT, {
      reach: async () => ({ kind: 'ssh', host: 'test-box', port: 8787 }),
      place,
    })
    expect(result).toEqual({ ok: true, text: '/srv/note.txt' })
    expect(place).toHaveBeenCalledWith({ kind: 'ssh', host: 'test-box' }, INPUT)
  })
})
