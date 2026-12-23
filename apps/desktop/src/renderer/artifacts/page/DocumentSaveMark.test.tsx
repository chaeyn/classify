/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetCatalog, startCatalog } from '../catalog'
import { setDocumentsApi } from '../client'
import { createDocumentsMemory } from '../memory'
import { DocumentSaveMark } from './DocumentSaveMark'

afterEach(() => {
  cleanup()
  setDocumentsApi(null)
  resetCatalog()
  delete (window as { classify?: unknown }).classify
})

beforeEach(() => {
  Object.assign(window, { classify: { platform: 'darwin' } })
})

function label(): string {
  return screen.getByRole('status').querySelector('.document-save-mark-label')?.textContent ?? ''
}

function detail(): string {
  return screen.getByRole('status').querySelector('.document-save-detail')?.textContent ?? ''
}

describe('DocumentSaveMark', () => {
  it('moves from Saving… to Saved and does not go back to the device sentence', async () => {
    const api = createDocumentsMemory()
    setDocumentsApi(api)
    api.seed([{ id: 'document-plan', title: 'Field report', body: 'River' }])
    api.show({
      id: 'document-plan',
      level: 'device',
      pending: 1,
      offline: false,
      backup: { at: null, documentSeq: 0 },
    })
    startCatalog(api)
    render(<DocumentSaveMark documentId="document-plan" />)
    expect(await screen.findByText('Saving…')).toBeTruthy()
    expect(label()).toBe('Saving…')
    expect(detail()).toContain('Saved on this Mac')

    api.show({
      id: 'document-plan',
      level: 'server',
      pending: 0,
      backup: { at: null, documentSeq: 0 },
    })
    await waitFor(() => expect(label()).toBe('Saved'))
    expect(detail()).toBe('Saved on server')

    const recent = new Date(Date.now() - 60_000).toISOString()
    api.show({
      id: 'document-plan',
      level: 'backed-up',
      pending: 0,
      backup: { at: recent, documentSeq: 9 },
    })
    await waitFor(() => expect(detail().startsWith('Backed up ')).toBe(true))
    expect(label()).toBe('Saved')
  })

  it('says Offline while the server cannot be reached', async () => {
    const api = createDocumentsMemory()
    setDocumentsApi(api)
    api.seed([{ id: 'document-plan', title: 'Field report', body: 'River' }])
    api.show({
      id: 'document-plan',
      level: 'device',
      pending: 2,
      offline: true,
      backup: { at: null, documentSeq: 0 },
    })
    startCatalog(api)
    render(<DocumentSaveMark documentId="document-plan" />)
    expect(await screen.findByText('Offline')).toBeTruthy()
    expect(label()).toBe('Offline')
    expect(detail()).toContain('Offline, 2 changes waiting')
  })
})
