import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cacheLine, createRepo, runVitest } from '../helpers/repo.js'

/**
 * Four inputs the recorder cannot see directly. Each case fails against 0.1.0, where all
 * four replayed a stale pass.
 */
const created: string[] = []

const repo = (files: Record<string, string>): string => {
  const dir = createRepo(files)
  created.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('import.meta.glob', () => {
  it('never replays a file whose glob could match a new module', () => {
    const dir = repo({
      'src/features/a.ts': 'export const a = 1\n',
      'tests/glob.test.ts': [
        "import { expect, it } from 'vitest'",
        "const modules = import.meta.glob('../src/features/*.ts', { eager: true })",
        "it('sees one feature', () => { expect(Object.keys(modules)).toHaveLength(1) })",
        '',
      ].join('\n'),
    })
    expect(runVitest(dir).stdout).toContain('running 1.')
    writeFileSync(join(dir, 'src', 'features', 'b.ts'), 'export const b = 2\n')
    const second = runVitest(dir)
    // The new file would make the test fail; a replayed pass would hide that.
    expect(cacheLine(second)).toContain('0 of 1')
    expect(second.status).not.toBe(0)
  })
})

describe('environment reads', () => {
  it('re-runs a file when a variable it read changed', () => {
    const dir = repo({
      'tests/env.test.ts': ["import { expect, it } from 'vitest'", "it('reads a flag', () => { expect(process.env.GAP_FLAG).toBe('on') })", ''].join('\n'),
    })
    expect(cacheLine(runVitest(dir, { GAP_FLAG: 'on' }))).toContain('0 of 1')
    expect(cacheLine(runVitest(dir, { GAP_FLAG: 'on' }))).toContain('1 of 1')
    const changed = runVitest(dir, { GAP_FLAG: 'off' })
    expect(cacheLine(changed)).toContain('0 of 1')
    expect(changed.status).not.toBe(0)
  })

  it('ignores a variable the file never read', () => {
    const dir = repo({
      'tests/quiet.test.ts': ["import { expect, it } from 'vitest'", "it('does not read the flag', () => { expect(1).toBe(1) })", ''].join('\n'),
    })
    expect(cacheLine(runVitest(dir, { GAP_FLAG: 'on' }))).toContain('0 of 1')
    expect(cacheLine(runVitest(dir, { GAP_FLAG: 'off' }))).toContain('1 of 1')
  })
})

describe('snapshots', () => {
  it('re-runs a file when its snapshot file changed', () => {
    const header = '// Vitest Snapshot v1, https://vitest.dev/guide/snapshot.html\n\n'
    const snapshot = (body: string): string => `${header}exports[\`matches 1\`] = \`\n${body}\n\`;\n`
    const dir = repo({
      'tests/snap.test.ts': ["import { expect, it } from 'vitest'", "it('matches', () => { expect({ x: 1 }).toMatchSnapshot() })", ''].join('\n'),
      // Written up front: CI refuses to create a snapshot during the run, so the first pass has to compare, not write.
      'tests/__snapshots__/snap.test.ts.snap': snapshot('{\n  "x": 1,\n}'),
    })
    const first = runVitest(dir)
    expect(cacheLine(first)).toContain('0 of 1')
    expect(first.status).toBe(0)
    expect(cacheLine(runVitest(dir))).toContain('1 of 1')
    writeFileSync(join(dir, 'tests', '__snapshots__', 'snap.test.ts.snap'), snapshot('"wrong"'))
    const changed = runVitest(dir)
    expect(cacheLine(changed)).toContain('0 of 1')
    expect(changed.status).not.toBe(0)
  })
})

describe('__mocks__ directories', () => {
  it('re-runs a file when a mock file appears beside its subject', () => {
    const dir = repo({
      'src/math.ts': "export const value = (): string => 'real'\n",
      'tests/mock.test.ts': [
        "import { expect, it, vi } from 'vitest'",
        "import { value } from '../src/math.js'",
        "vi.mock('../src/math.js')",
        "it('automocks', () => { expect(value()).toBeUndefined() })",
        '',
      ].join('\n'),
    })
    expect(cacheLine(runVitest(dir))).toContain('0 of 1')
    expect(cacheLine(runVitest(dir))).toContain('1 of 1')
    mkdirSync(join(dir, 'src', '__mocks__'), { recursive: true })
    writeFileSync(join(dir, 'src', '__mocks__', 'math.ts'), "export const value = (): string => 'mocked'\n")
    const changed = runVitest(dir)
    expect(cacheLine(changed)).toContain('0 of 1')
    expect(changed.status).not.toBe(0)
  })
})