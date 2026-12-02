import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentMarker, editedSince, entryName, hasOwnFile, matches, snapshotInputs, validate } from '../../src/entry.js'
import { FORMAT, type CacheEntry } from '../../src/types.js'
import { fixture, resetAll, type Fixture } from '../helpers/fixture.js'

let dir: Fixture

beforeEach(() => {
  dir = fixture()
  resetAll()
  mkdirSync(join(dir.root, 'src'), { recursive: true })
  writeFileSync(join(dir.root, 'src', 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(dir.root, 'tests.test.ts'), 'test\n')
})

afterEach(() => {
  dir.cleanup()
  resetAll()
})

const entryFor = (inputs: Record<string, string>): CacheEntry => ({ schema: FORMAT, test: 'tests.test.ts', project: 'node', inputs, writtenAt: new Date(0).toISOString() })

describe('markers', () => {
  it('hashes file content, a directory listing, and existence', () => {
    expect(currentMarker(dir.root, 'file:src/a.ts')).toMatch(/^[a-f0-9]{64}$/)
    expect(currentMarker(dir.root, 'dir:src')).toMatch(/^[a-f0-9]{64}$/)
    expect(currentMarker(dir.root, 'exists:tests.test.ts')).toBe('1')
    expect(currentMarker(dir.root, 'exists:missing.txt')).toBe('0')
    expect(currentMarker(dir.root, 'file:missing.txt')).toBe('missing')
  })

  it('changes the directory marker when an entry is added', () => {
    const before = currentMarker(dir.root, 'dir:src')
    writeFileSync(join(dir.root, 'src', 'b.ts'), '')
    expect(currentMarker(dir.root, 'dir:src')).not.toBe(before)
  })

  it('hashes an environment variable read, and reads an unset one as missing', () => {
    const name = 'VITEST_RESULT_CACHE_TEST_MARKER'
    delete process.env[name]
    expect(currentMarker(dir.root, `env:${name}`)).toBe('missing')
    process.env[name] = 'first'
    const first = currentMarker(dir.root, `env:${name}`)
    expect(first).not.toBe('missing')
    process.env[name] = 'second'
    expect(currentMarker(dir.root, `env:${name}`)).not.toBe(first)
    delete process.env[name]
  })
})

describe('snapshotInputs', () => {
  it('keeps repository files and drops paths outside the root', () => {
    const inputs = snapshotInputs(dir.root, { files: [join(dir.root, 'src/a.ts'), '/etc/hosts'], dirs: [], exists: [] }, [join(dir.root, 'tests.test.ts')])
    expect(Object.keys(inputs).sort()).toEqual(['file:src/a.ts', 'file:tests.test.ts'])
  })

  it('drops node_modules and .git paths', () => {
    const inputs = snapshotInputs(dir.root, { files: [join(dir.root, 'node_modules/x/y.js'), join(dir.root, '.git/HEAD')], dirs: [], exists: [] }, [])
    expect(inputs).toEqual({})
  })

  it('drops the cache directory itself', () => {
    const cache = join(dir.root, '.cache')
    mkdirSync(cache, { recursive: true })
    writeFileSync(join(cache, 'entry.json'), '{}')
    const inputs = snapshotInputs(dir.root, { files: [join(cache, 'entry.json')], dirs: [], exists: [] }, [], cache)
    expect(inputs).toEqual({})
  })
})

describe('entry identity', () => {
  it('names an entry by its inputs, in any order', () => {
    expect(entryName({ 'file:a': '1', 'file:b': '2' })).toBe(entryName({ 'file:b': '2', 'file:a': '1' }))
    expect(entryName({ 'file:a': '1' })).not.toBe(entryName({ 'file:a': '2' }))
  })

  it('requires the entry to record its own test file', () => {
    expect(hasOwnFile(entryFor({ 'file:tests.test.ts': 'x' }))).toBe(true)
    expect(hasOwnFile(entryFor({ 'file:src/a.ts': 'x' }))).toBe(false)
  })
})

describe('matches', () => {
  it('accepts an entry whose inputs are unchanged', () => {
    const inputs = snapshotInputs(dir.root, { files: [join(dir.root, 'src/a.ts')], dirs: [], exists: [] }, [join(dir.root, 'tests.test.ts')])
    expect(matches(entryFor(inputs), dir.root)).toBe(true)
  })

  it('rejects an entry after an input changes', () => {
    const inputs = snapshotInputs(dir.root, { files: [join(dir.root, 'src/a.ts')], dirs: [], exists: [] }, [join(dir.root, 'tests.test.ts')])
    writeFileSync(join(dir.root, 'src', 'a.ts'), 'export const a = 2\n')
    expect(matches(entryFor(inputs), dir.root)).toBe(false)
  })

  it('rejects an entry for a test file that is gone', () => {
    const inputs = snapshotInputs(dir.root, { files: [], dirs: [], exists: [] }, [join(dir.root, 'tests.test.ts')])
    writeFileSync(join(dir.root, 'tests.test.ts'), 'changed\n')
    expect(matches(entryFor(inputs), dir.root)).toBe(false)
  })

  it('rejects an entry that does not name its own test file', () => {
    expect(matches(entryFor({ 'file:src/a.ts': currentMarker(dir.root, 'file:src/a.ts') }), dir.root)).toBe(false)
  })
})

describe('validate', () => {
  it('accepts a well formed entry', () => {
    expect(validate(entryFor({ 'file:tests.test.ts': 'x' }))).toBe(true)
  })

  it('rejects another format, a missing test, and a non-string marker', () => {
    expect(validate({ ...entryFor({}), schema: 'other/1' })).toBe(false)
    expect(validate({ schema: FORMAT, project: 'node', inputs: {} })).toBe(false)
    expect(validate({ ...entryFor({}), inputs: { 'file:a': 1 } })).toBe(false)
    expect(validate(null)).toBe(false)
    expect(validate('entry')).toBe(false)
  })
})

describe('editedSince', () => {
  it('flags a file written after the run started', () => {
    const inputs = snapshotInputs(dir.root, { files: [join(dir.root, 'src/a.ts')], dirs: [], exists: [] }, [])
    expect(editedSince(dir.root, inputs, 0)).toBe(true)
  })

  it('ignores a file that has not changed since the run started', () => {
    const inputs = snapshotInputs(dir.root, { files: [join(dir.root, 'src/a.ts')], dirs: [], exists: [] }, [])
    expect(editedSince(dir.root, inputs, Date.now() + 60_000)).toBe(false)
  })
})