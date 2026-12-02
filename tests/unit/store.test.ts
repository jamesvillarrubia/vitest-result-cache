import { mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentMarker } from '../../src/entry.js'
import { LocalStore } from '../../src/store.js'
import { FORMAT, type CacheEntry } from '../../src/types.js'
import { fixture, resetAll, type Fixture } from '../helpers/fixture.js'

let dir: Fixture
let store: LocalStore

const KEY = 'a'.repeat(32)
const OTHER = 'b'.repeat(32)

const entry = (variant = '1'): CacheEntry => ({
  schema: FORMAT,
  test: 'tests.test.ts',
  project: 'node',
  inputs: { 'file:tests.test.ts': variant },
  writtenAt: new Date(0).toISOString(),
})

beforeEach(() => {
  dir = fixture()
  resetAll()
  writeFileSync(join(dir.root, 'tests.test.ts'), 'test\n')
  store = new LocalStore(join(dir.root, '.cache'), { maxEntriesPerKey: 8, maxBytes: 0 })
})

afterEach(() => {
  dir.cleanup()
  resetAll()
})

describe('LocalStore', () => {
  it('returns what it wrote', async () => {
    await store.put(KEY, entry())
    const values = []
    for await (const value of store.entries(KEY)) values.push(value)
    expect(values).toEqual([entry()])
    expect(await store.get(KEY)).toEqual(entry())
  })

  it('keeps several dependency sets under one key', async () => {
    await store.put(KEY, entry('1'))
    await store.put(KEY, entry('2'))
    const values = []
    for await (const value of store.entries(KEY)) values.push(value)
    expect(values).toHaveLength(2)
  })

  it('keeps the newest maxEntries entries and drops the rest', async () => {
    const small = new LocalStore(join(dir.root, '.small'), { maxEntriesPerKey: 2, maxBytes: 0 })
    for (let index = 0; index < 5; index++) await small.put(KEY, entry(String(index)))
    expect(readdirSync(join(dir.root, '.small', 'results', KEY))).toHaveLength(2)
  })

  it('reads a damaged entry as a miss and removes it', async () => {
    await store.put(KEY, entry())
    const file = join(dir.root, '.cache', 'results', KEY, 'broken.json')
    writeFileSync(file, '{ not json')
    const values = []
    for await (const value of store.entries(KEY)) values.push(value)
    expect(values).toEqual([entry()])
    expect(readdirSync(join(dir.root, '.cache', 'results', KEY))).not.toContain('broken.json')
  })

  it('refuses a key that is not 32 hex characters', async () => {
    const unsafe = '../../etc'
    await store.put(unsafe, entry())
    const values = []
    for await (const value of store.entries(unsafe)) values.push(value)
    expect(values).toEqual([])
    await store.deleteKey(unsafe)
  })

  it('refuses an entry without its own test file', async () => {
    await store.put(KEY, { ...entry(), inputs: { 'file:src/a.ts': 'x' } })
    expect(await store.get(KEY)).toBeUndefined()
  })

  it('deletes every entry under a key and leaves the rest', async () => {
    await store.put(KEY, entry())
    await store.put(OTHER, entry())
    await store.deleteKey(KEY)
    expect(await store.get(KEY)).toBeUndefined()
    expect(await store.get(OTHER)).toEqual(entry())
  })

  it('evicts the oldest entries when the store passes maxBytes', async () => {
    const bounded = new LocalStore(join(dir.root, '.bounded'), { maxEntriesPerKey: 8, maxBytes: 200 })
    await bounded.put(KEY, entry('oldest'))
    await bounded.put(KEY, entry('middle'))
    await bounded.put(KEY, entry('newest'))
    const keyDir = join(dir.root, '.bounded', 'results', KEY)
    const names = readdirSync(keyDir).sort()
    const oldest = join(keyDir, names[0] as string)
    utimesSync(oldest, new Date(0), new Date(0))
    bounded.sweep(true)
    const left = readdirSync(keyDir)
    expect(left.length).toBeLessThan(3)
    expect(left.length).toBeGreaterThan(0)
  })
})

describe('markers used by the store', () => {
  it('match the file the entry names', () => {
    expect(currentMarker(dir.root, 'file:tests.test.ts')).not.toBe('missing')
    mkdirSync(join(dir.root, 'empty'), { recursive: true })
    expect(currentMarker(dir.root, 'dir:empty')).toMatch(/^[a-f0-9]{64}$/)
  })
})