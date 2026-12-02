import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readQuarantine, writeQuarantine } from '../../src/quarantine.js'
import { fixture, type Fixture } from '../helpers/fixture.js'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

let dir: Fixture

beforeEach(() => {
  dir = fixture()
})

afterEach(() => {
  dir.cleanup()
})

describe('quarantine', () => {
  it('round trips a sorted list', () => {
    writeQuarantine(dir.root, new Set(['b.test.ts', 'a.test.ts']))
    expect([...readQuarantine(dir.root)]).toEqual(['a.test.ts', 'b.test.ts'])
  })

  it('reads a missing or damaged file as empty', () => {
    expect(readQuarantine(dir.root).size).toBe(0)
    writeFileSync(join(dir.root, 'quarantine.json'), '{ not json')
    expect(readQuarantine(dir.root).size).toBe(0)
    writeFileSync(join(dir.root, 'quarantine.json'), '{"a":1}')
    expect(readQuarantine(dir.root).size).toBe(0)
  })
})