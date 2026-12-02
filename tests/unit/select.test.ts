import { describe, expect, it } from 'vitest'
import { DEFAULT_GLOBAL_GLOBS, matchesGlob, parseNameStatusZ, selectTests } from '../../src/select.js'

describe('matchesGlob', () => {
  it('matches within one segment with *', () => {
    expect(matchesGlob('tsconfig.build.json', 'tsconfig*.json')).toBe(true)
    expect(matchesGlob('nested/tsconfig.json', 'tsconfig*.json')).toBe(false)
  })

  it('matches across segments with **', () => {
    expect(matchesGlob('.github/workflows/ci.yml', '.github/workflows/**')).toBe(true)
    expect(matchesGlob('.github/workflows/nested/deep.yml', '.github/workflows/**')).toBe(true)
  })

  it('matches zero or more whole segments with **/', () => {
    expect(matchesGlob('ci.yml', '**/*.yml')).toBe(true)
    expect(matchesGlob('a/b/ci.yml', '**/*.yml')).toBe(true)
  })

  it('treats a dot literally', () => {
    expect(matchesGlob('packageXjson', 'package.json')).toBe(false)
    expect(matchesGlob('package.json', 'package.json')).toBe(true)
  })
})

describe('parseNameStatusZ', () => {
  it('splits added, modified, deleted and renamed paths', () => {
    // `--no-renames` reports a rename as a delete of the old path plus an add of the new one.
    const output = ['M', 'src/a.ts', 'A', 'src/b.ts', 'D', 'src/c.ts', 'D', 'src/old.ts', 'A', 'src/new.ts'].join('\0') + '\0'
    expect(parseNameStatusZ(output)).toEqual({ changed: ['src/a.ts', 'src/b.ts', 'src/new.ts'], deleted: ['src/c.ts', 'src/old.ts'] })
  })

  it('reads an empty diff as no changes', () => {
    expect(parseNameStatusZ('')).toEqual({ changed: [], deleted: [] })
  })
})

describe('selectTests', () => {
  it('selects every test when a global file changed', () => {
    expect(selectTests({ changed: ['pnpm-lock.yaml'], deleted: [] })).toBe('all')
    expect(selectTests({ changed: [], deleted: ['package.json'] })).toBe('all')
  })

  it('keeps the records when only source files changed', () => {
    expect(selectTests({ changed: ['src/a.ts', 'tests/a.test.ts'], deleted: [] })).toBe('recorded')
  })

  it('takes a custom glob list', () => {
    expect(selectTests({ changed: ['src/a.ts'], deleted: [] }, ['src/**'])).toBe('all')
  })

  it('ships globs with no repository-specific entry', () => {
    expect(DEFAULT_GLOBAL_GLOBS).toContain('package.json')
    expect(DEFAULT_GLOBAL_GLOBS.some((glob) => glob.startsWith('scripts/'))).toBe(false)
  })
})