import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { managedRunDirectory } from '../../src/reporter.js'

const cache = '/repo/.vitest-result-cache'

describe('run directory guard', () => {
  it('accepts a directory this package names', () => {
    expect(managedRunDirectory(join(cache, 'runs', '4242-lx9k2'), cache)).toBe(true)
  })

  it('rejects a path outside the runs directory', () => {
    expect(managedRunDirectory('/tmp/somebody-elses-work', cache)).toBe(false)
    expect(managedRunDirectory(join(cache, 'results'), cache)).toBe(false)
    expect(managedRunDirectory(join(cache, 'runs', '..', 'results'), cache)).toBe(false)
  })

  it('rejects a name this package never makes', () => {
    expect(managedRunDirectory(join(cache, 'runs', 'not-ours'), cache)).toBe(false)
    expect(managedRunDirectory(join(cache, 'runs', '4242-lx9k2', 'nested'), cache)).toBe(false)
  })
})