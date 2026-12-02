import { spawnSync } from 'node:child_process'
import { mkdirSync, opendirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { finishRecording, startRecording, stopRecording } from '../../src/recorder.js'
import { fixture, type Fixture } from '../helpers/fixture.js'

let dir: Fixture
let other: Fixture

beforeEach(() => {
  dir = fixture()
  other = fixture()
  mkdirSync(join(dir.root, 'src'), { recursive: true })
  writeFileSync(join(dir.root, 'src', 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(dir.root, 'tests.test.ts'), 'test\n')
})

afterEach(() => {
  stopRecording()
  dir.cleanup()
  other.cleanup()
})

describe('recorder', () => {
  it('records a file read through node:fs', () => {
    startRecording(join(dir.root, 'tests.test.ts'), dir.root)
    readFileSync(join(dir.root, 'src', 'a.ts'), 'utf8')
    const record = finishRecording()
    expect(record?.files).toContain(join(dir.root, 'src', 'a.ts'))
    expect(record?.uncacheable).toBe(false)
  })

  it('marks a file that spawns an arbitrary child as uncacheable', () => {
    startRecording(join(dir.root, 'tests.test.ts'), dir.root)
    spawnSync(process.execPath, ['-e', ''])
    expect(finishRecording()?.uncacheable).toBe(true)
  })

  it('keeps a git child that runs outside the repository in a directory of its own', () => {
    startRecording(join(dir.root, 'tests.test.ts'), dir.root)
    spawnSync('git', ['--version'], { cwd: other.root })
    expect(finishRecording()?.uncacheable).toBe(false)
  })

  it('marks a file that reads a directory handle as uncacheable', () => {
    startRecording(join(dir.root, 'tests.test.ts'), dir.root)
    const handle = opendirSync(dir.root)
    handle.close()
    expect(finishRecording()?.uncacheable).toBe(true)
  })
})