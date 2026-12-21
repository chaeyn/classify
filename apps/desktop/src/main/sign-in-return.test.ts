import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { APP_MENU_CHANNELS } from '../shared/app-menu'
import {
  createSignInReturn,
  inviteGateway,
  isReturnUrl,
  RETURN_SCHEME,
  returnTarget,
  returnUrlInArgv,
  SIGN_IN_RETURN_URLS,
  type ReturnWindow,
} from './sign-in-return'

function fakeWindow(state: { minimized?: boolean; visible?: boolean; destroyed?: boolean } = {}) {
  const calls: string[] = []
  const sent: unknown[][] = []
  const window: ReturnWindow = {
    isDestroyed: () => state.destroyed ?? false,
    isMinimized: () => state.minimized ?? false,
    isVisible: () => state.visible ?? true,
    restore: () => calls.push('restore'),
    show: () => calls.push('show'),
    focus: () => calls.push('focus'),
    webContents: { send: (...args: unknown[]) => sent.push(args) },
  }
  return { window, calls, sent }
}

describe('sign-in return URL', () => {
  it('reads the section from classify:// and maru:// sign-in URLs and finds them in launch arguments', () => {
    expect(RETURN_SCHEME).toBe('classify')
    expect(SIGN_IN_RETURN_URLS.models).toBe('classify://sign-in?to=models')
    expect(SIGN_IN_RETURN_URLS.connectors).toBe('classify://sign-in?to=connectors')
    expect(returnTarget(SIGN_IN_RETURN_URLS.models)).toBe('models')
    expect(returnTarget(SIGN_IN_RETURN_URLS.connectors)).toBe('connectors')
    expect(returnTarget('maru://sign-in?to=models')).toBe('models')
    expect(returnTarget('maru://sign-in?to=connectors')).toBe('connectors')
    expect(returnTarget('classify://sign-in?to=elsewhere')).toBeNull()
    expect(returnTarget('maru://sign-in?to=elsewhere')).toBeNull()
    expect(returnTarget('classify://document/abc')).toBeNull()
    expect(returnTarget('maru://document/abc')).toBeNull()
    expect(returnTarget('https://sign-in?to=models')).toBeNull()
    expect(returnTarget('not a url')).toBeNull()
    expect(isReturnUrl('classify://document/abc')).toBe(true)
    expect(isReturnUrl('maru://document/abc')).toBe(true)
    expect(isReturnUrl('https://example.com')).toBe(false)
    expect(returnUrlInArgv(['/app/Classify', '--flag', SIGN_IN_RETURN_URLS.models])).toBe(
      SIGN_IN_RETURN_URLS.models,
    )
    expect(returnUrlInArgv(['/app/Classify', '--flag', 'maru://sign-in?to=connectors'])).toBe(
      'maru://sign-in?to=connectors',
    )
    expect(returnUrlInArgv(['/app/Classify', '--flag'])).toBeNull()
  })

  it('brings a minimized window forward and asks the renderer to show the section', () => {
    const { window, calls, sent } = fakeWindow({ minimized: true, visible: false })
    const focusApp = vi.fn()
    const handler = createSignInReturn({
      getWindow: () => window,
      focusApp,
      channel: APP_MENU_CHANNELS.action,
    })
    expect(handler.open(SIGN_IN_RETURN_URLS.connectors)).toBe(true)
    expect(calls).toEqual(['restore', 'show', 'focus'])
    expect(focusApp).toHaveBeenCalledTimes(1)
    expect(sent).toEqual([[APP_MENU_CHANNELS.action, 'sign-in-connectors']])
    expect(handler.open('maru://document/abc')).toBe(true)
    expect(sent).toHaveLength(1)
    expect(handler.open('https://example.com')).toBe(false)
  })

  it('focuses the window when a sign-in finishes and ignores a closed window', () => {
    const open = fakeWindow()
    const handler = createSignInReturn({
      getWindow: () => open.window,
      focusApp: () => undefined,
      channel: APP_MENU_CHANNELS.action,
    })
    handler.finished()
    expect(open.calls).toEqual(['focus'])
    expect(open.sent).toEqual([])
    const closed = fakeWindow({ destroyed: true })
    const none = createSignInReturn({
      getWindow: () => closed.window,
      focusApp: () => undefined,
      channel: APP_MENU_CHANNELS.action,
    })
    expect(none.open(SIGN_IN_RETURN_URLS.models)).toBe(true)
    none.finished()
    expect(closed.calls).toEqual([])
    expect(closed.sent).toEqual([])
  })

  it('registers both classify and maru schemes in the packaged app', () => {
    const builder = readFileSync(join(__dirname, '../../electron-builder.yml'), 'utf8')
    expect(builder).toMatch(
      /protocols:\n\s+- name: Classify\n\s+schemes:\n\s+- classify\n\s+- maru\n/,
    )
  })

  it('keeps the gateway of classify:// and maru:// invite links for the renderer', () => {
    expect(inviteGateway('classify://connect/google?gateway=https://gateway.example.com')).toBe(
      'https://gateway.example.com',
    )
    expect(inviteGateway('maru://connect/google?gateway=https://gateway.example.com')).toBe(
      'https://gateway.example.com',
    )
    expect(inviteGateway('classify://connect/google?gateway=http://gateway.example.com')).toBeNull()
    expect(inviteGateway('maru://connect/google?gateway=http://gateway.example.com')).toBeNull()
    expect(inviteGateway('classify://connect/google?gateway=gateway.example.com/mcp')).toBe(
      'https://gateway.example.com',
    )
    expect(inviteGateway('maru://connect/google?gateway=gateway.example.com/mcp')).toBe(
      'https://gateway.example.com',
    )
    expect(inviteGateway('maru://connect/slack?gateway=https://gateway.example.com')).toBeNull()
    expect(inviteGateway('classify://connect/google')).toBeNull()
    expect(inviteGateway('maru://connect/google')).toBeNull()
    const { window, sent } = fakeWindow()
    const handler = createSignInReturn({
      getWindow: () => window,
      focusApp: () => undefined,
      channel: APP_MENU_CHANNELS.action,
    })
    expect(handler.takeInvite()).toBeNull()
    expect(handler.open('maru://connect/google?gateway=https%3A%2F%2Fgateway.example.com%2F')).toBe(
      true,
    )
    expect(sent).toEqual([[APP_MENU_CHANNELS.invite]])
    expect(handler.takeInvite()).toBe('https://gateway.example.com')
    expect(handler.takeInvite()).toBeNull()
    handler.open('maru://connect/google?gateway=javascript:alert(1)')
    expect(handler.takeInvite()).toBeNull()
    const closed = createSignInReturn({
      getWindow: () => null,
      focusApp: () => undefined,
      channel: APP_MENU_CHANNELS.action,
    })
    closed.open('maru://connect/google?gateway=https://gateway.example.com')
    expect(closed.takeInvite()).toBe('https://gateway.example.com')
  })
})
