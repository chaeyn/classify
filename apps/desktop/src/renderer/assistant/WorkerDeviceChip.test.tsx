// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkerView } from '../../shared/jobs'
import { WorkerDeviceChip } from './WorkerRows'

afterEach(cleanup)

const worker = (change: Partial<WorkerView>) =>
  ({ id: 'job', status: 'running', ...change }) as WorkerView

describe('Worker device chip', () => {
  it('shows the device name', () => {
    const { container } = render(
      <WorkerDeviceChip
        worker={worker({
          deviceId: 'dev-primary',
          deviceName: 'test-box',
          placement: 'pinned for this job',
        })}
      />,
    )
    const chip = container.querySelector('.worker-device-chip')
    expect(chip?.querySelector('.worker-device-name')?.textContent).toBe('test-box')
    expect(chip?.getAttribute('title')).toBe('test-box · pinned for this job')
  })

  it('shows a neutral label, not the id, when the name is unknown', () => {
    const { container } = render(
      <WorkerDeviceChip
        worker={worker({ deviceId: 'dev-primary', placement: 'pinned for this job' })}
      />,
    )
    const chip = container.querySelector('.worker-device-chip')
    expect(chip?.textContent).not.toContain('dev-primary')
    expect(chip?.querySelector('.worker-device-name')?.textContent).toBe('Device')
    expect(chip?.getAttribute('title')).toBe('Device · pinned for this job (dev-primary)')
  })
})

describe('Worker device chip layout', () => {
  const css = readFileSync(join(__dirname, 'workers.css'), 'utf8').replace(/\s+/g, ' ')
  const block = (selector: string) => {
    const at = css.indexOf(`${selector} {`)
    if (at < 0) throw new Error(`missing selector ${selector}`)
    return css.slice(at, css.indexOf('}', at))
  }

  it('sizes the chip from its content, without percentage widths inside it', () => {
    for (const selector of ['.worker-device-name', '.worker-device-sep', '.worker-device-reason']) {
      expect(block(selector)).not.toMatch(/width:\s*[\d.]+%/)
    }
  })

  it('still truncates a long name', () => {
    const name = block('.worker-device-name')
    expect(name).toContain('min-width: 0')
    expect(name).toMatch(/max-width: \d+ch/)
    expect(name).toContain('text-overflow: ellipsis')
  })
})
