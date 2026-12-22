import { describe, expect, it } from 'vitest'
import { formatWorkerReport, isWorkerProgressReport } from './workerReport'

describe('isWorkerProgressReport', () => {
  it('treats multi-line progress as a report', () => {
    expect(isWorkerProgressReport('## Report\n\nA | B')).toBe(true)
    expect(isWorkerProgressReport('line one\r\nline two')).toBe(true)
  })

  it('keeps single-line status and waiting notes as notes', () => {
    expect(isWorkerProgressReport('Editing login.ts')).toBe(false)
    expect(isWorkerProgressReport('Finished')).toBe(false)
    expect(isWorkerProgressReport('Waiting for your input')).toBe(false)
    expect(isWorkerProgressReport('')).toBe(false)
    expect(isWorkerProgressReport(undefined)).toBe(false)
  })
})

describe('formatWorkerReport', () => {
  it('adds a delimiter row to a delimiter-less pipe table', () => {
    expect(formatWorkerReport('Model | F1 | Recall\nY5 | 0.883 | 0.91\nBase | 0.812 | 0.84')).toBe(
      'Model | F1 | Recall\n--- | --- | ---\nY5 | 0.883 | 0.91\nBase | 0.812 | 0.84',
    )
  })

  it('leaves a GFM table with a delimiter row unchanged', () => {
    const table = '| Suite | Result |\n| --- | --- |\n| unit | pass |'
    expect(formatWorkerReport(table)).toBe(table)
  })

  it('leaves a single prose line with a pipe unchanged', () => {
    const prose = 'Use the pipe | to split fields.'
    expect(formatWorkerReport(prose)).toBe(prose)
  })

  it('ignores pipe rows inside fenced code', () => {
    const code = '```text\nModel | F1\nY5 | 0.9\n```'
    expect(formatWorkerReport(code)).toBe(code)
  })

  it('separates a detected table from surrounding prose', () => {
    expect(formatWorkerReport('Results:\nModel | F1\nY5 | 0.9\nDone.')).toBe(
      'Results:\n\nModel | F1\n--- | ---\nY5 | 0.9\n\nDone.',
    )
  })
})
