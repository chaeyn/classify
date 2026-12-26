import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveServerDataDir } from './data-dir'

const HOME = '/Users/test'

describe('resolveServerDataDir', () => {
  it('prefers CLASSIFY_HOME over MARU_HOME and an existing directory', () => {
    expect(
      resolveServerDataDir(
        { CLASSIFY_HOME: 'relative/classify', MARU_HOME: 'relative/maru' },
        HOME,
        () => true,
      ),
    ).toBe(resolve('relative/classify'))
  })

  it('uses MARU_HOME when CLASSIFY_HOME is absent or blank', () => {
    expect(
      resolveServerDataDir({ CLASSIFY_HOME: '  ', MARU_HOME: ' relative/maru ' }, HOME, () => true),
    ).toBe(resolve('relative/maru'))
    expect(resolveServerDataDir({ MARU_HOME: 'relative/maru' }, HOME, () => true)).toBe(
      resolve('relative/maru'),
    )
  })

  it('uses an existing ~/.classify when no override is set', () => {
    expect(resolveServerDataDir({}, HOME, (path) => path === join(HOME, '.classify'))).toBe(
      join(HOME, '.classify'),
    )
    expect(resolveServerDataDir({ MARU_HOME: '   ' }, HOME, () => true)).toBe(
      join(HOME, '.classify'),
    )
  })

  it('keeps ~/.maru when ~/.classify does not exist', () => {
    expect(resolveServerDataDir({}, HOME, () => false)).toBe(join(HOME, '.maru'))
  })
})
