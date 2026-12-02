import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { environmentKey, globalInputsHash, keyForModule, resultKey } from '../../src/keys.js'
import { configure, resetOptions } from '../../src/options.js'
import { fixture, type Fixture } from '../helpers/fixture.js'

let dir: Fixture

const module = (root: string, options: { project?: string; setup?: string[] } = {}): { moduleId: string; project: { name: string; config: { setupFiles: string[] } } } => ({
  moduleId: join(root, 'tests', 'a.test.ts'),
  project: { name: options.project ?? 'node', config: { setupFiles: options.setup ?? [] } },
})

beforeEach(() => {
  dir = fixture()
  resetOptions()
  mkdirSync(join(dir.root, 'tests'), { recursive: true })
  writeFileSync(join(dir.root, 'tests', 'a.test.ts'), 'test\n')
  writeFileSync(join(dir.root, 'package.json'), '{}\n')
  writeFileSync(join(dir.root, 'vitest.config.ts'), 'export default {}\n')
  writeFileSync(join(dir.root, 'setup.ts'), 'export {}\n')
})

afterEach(() => {
  dir.cleanup()
  resetOptions()
})

describe('environmentKey', () => {
  it('separates projects, vitest versions and listed environment variables', () => {
    const base = environmentKey({ vitestVersion: '5.1.1', project: 'node' })
    expect(environmentKey({ vitestVersion: '5.1.1', project: 'components' })).not.toBe(base)
    expect(environmentKey({ vitestVersion: '5.2.0', project: 'node' })).not.toBe(base)
    configure({ env: ['FEATURE'] })
    expect(environmentKey({ vitestVersion: '5.1.1', project: 'node' }, { FEATURE: 'on' })).not.toBe(base)
    expect(environmentKey({ vitestVersion: '5.1.1', project: 'node' }, { FEATURE: 'off' })).not.toBe(environmentKey({ vitestVersion: '5.1.1', project: 'node' }, { FEATURE: 'on' }))
  })
})

describe('globalInputsHash', () => {
  it('changes when a global file changes', () => {
    const before = globalInputsHash(dir.root, [])
    writeFileSync(join(dir.root, 'package.json'), '{"name":"changed"}\n')
    expect(globalInputsHash(dir.root, [])).not.toBe(before)
  })

  it('changes when a setup file changes', () => {
    const before = globalInputsHash(dir.root, ['setup.ts'])
    writeFileSync(join(dir.root, 'setup.ts'), 'export const x = 1\n')
    expect(globalInputsHash(dir.root, ['setup.ts'])).not.toBe(before)
  })

  it('hashes a missing global file as missing, so creating it invalidates', () => {
    const before = globalInputsHash(dir.root, ['extra.ts'])
    writeFileSync(join(dir.root, 'extra.ts'), 'created\n')
    expect(globalInputsHash(dir.root, ['extra.ts'])).not.toBe(before)
  })
})

describe('keyForModule', () => {
  it('gives one file two keys in two projects', () => {
    const node = keyForModule(module(dir.root), '5.1.1', dir.root)
    const components = keyForModule(module(dir.root, { project: 'components' }), '5.1.1', dir.root)
    expect(node).not.toBe(components)
    expect(node).toMatch(/^[a-f0-9]{32}$/)
  })

  it('gives the same file in the same project a stable key', () => {
    expect(keyForModule(module(dir.root), '5.1.1', dir.root)).toBe(keyForModule(module(dir.root), '5.1.1', dir.root))
  })

  it('changes when the project setup file changes', () => {
    const before = keyForModule(module(dir.root, { setup: ['setup.ts'] }), '5.1.1', dir.root)
    writeFileSync(join(dir.root, 'setup.ts'), 'export const y = 2\n')
    expect(keyForModule(module(dir.root, { setup: ['setup.ts'] }), '5.1.1', dir.root)).not.toBe(before)
  })
})

describe('resultKey', () => {
  it('changes with each part', () => {
    const key = resultKey('a.test.ts', 'env', 'global')
    expect(resultKey('b.test.ts', 'env', 'global')).not.toBe(key)
    expect(resultKey('a.test.ts', 'other', 'global')).not.toBe(key)
    expect(resultKey('a.test.ts', 'env', 'other')).not.toBe(key)
    expect(key).toMatch(/^[a-f0-9]{32}$/)
  })
})