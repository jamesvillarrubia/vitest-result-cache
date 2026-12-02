import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * The proof that the package works: two runs of a real Vitest suite, then one edit.
 *
 * The fixture has two test files that import different modules. The second run must replay
 * both, and an edit to one module must bring back exactly one file.
 */
const packageRoot = fileURLToPath(new URL('../..', import.meta.url))
const vitestBin = join(packageRoot, 'node_modules', 'vitest', 'vitest.mjs')
const distIndex = join(packageRoot, 'dist', 'index.js')

let repo = ''

const file = (path: string, contents: string): void => {
  writeFileSync(join(repo, path), contents)
}

function createRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vitest-result-cache-e2e-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'tests'), { recursive: true })
  // The package's own dependencies, so the fixture resolves vitest the way a consumer does.
  symlinkSync(join(packageRoot, 'node_modules'), join(dir, 'node_modules'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', private: true, type: 'module' }, null, 2))
  writeFileSync(join(dir, 'src', 'sum.ts'), 'export const sum = (a: number, b: number): number => a + b\n')
  writeFileSync(join(dir, 'src', 'one.ts'), 'export const one = (): number => 1\n')
  writeFileSync(join(dir, 'tests', 'sum.test.ts'), "import { expect, it } from 'vitest'\nimport { sum } from '../src/sum.js'\nit('adds', () => { expect(sum(1, 2)).toBe(3) })\n")
  writeFileSync(join(dir, 'tests', 'one.test.ts'), "import { expect, it } from 'vitest'\nimport { one } from '../src/one.js'\nit('is one', () => { expect(one()).toBe(1) })\n")
  writeFileSync(
    join(dir, 'vitest.config.ts'),
    `import { defineConfig } from 'vitest/config'\nimport { withResultCache } from '${pathToFileURL(distIndex).href}'\n\nexport default withResultCache(defineConfig({ test: { environment: 'node' } }))\n`,
  )
  return dir
}

function run(): string {
  const env: NodeJS.ProcessEnv = { ...process.env, VITEST_RESULT_CACHE_REVALIDATE: '0' }
  delete env.VITEST_RESULT_CACHE_DIR
  delete env.VITEST_RESULT_CACHE
  return execFileSync(process.execPath, [vitestBin, 'run'], { cwd: repo, encoding: 'utf8', env })
}

function createFailingRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vitest-result-cache-failing-'))
  mkdirSync(join(dir, 'tests'), { recursive: true })
  symlinkSync(join(packageRoot, 'node_modules'), join(dir, 'node_modules'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture-failing', private: true, type: 'module' }))
  writeFileSync(join(dir, 'tests', 'broken.test.ts'), "import { expect, it } from 'vitest'\nit('fails', () => { expect(1).toBe(2) })\n")
  writeFileSync(
    join(dir, 'vitest.config.ts'),
    `import { defineConfig } from 'vitest/config'\nimport { withResultCache } from '${pathToFileURL(distIndex).href}'\n\nexport default withResultCache(defineConfig({ test: { environment: 'node' } }))\n`,
  )
  return dir
}

beforeAll(() => {
  expect(existsSync(distIndex), 'run `pnpm build` before the integration test').toBe(true)
  repo = createRepo()
})

afterAll(() => {
  if (repo !== '') rmSync(repo, { recursive: true, force: true })
})

describe('two runs of a real suite', () => {
  it('runs everything the first time and replays everything the second time', () => {
    const first = run()
    expect(first).toContain('vitest-result-cache: 0 of 2 files passed before at these inputs; running 2.')

    const second = run()
    expect(second).toContain('vitest-result-cache: 2 of 2 files passed before at these inputs; running 0.')
    expect(existsSync(join(repo, '.vitest-result-cache', 'results'))).toBe(true)
  })

  it('re-runs exactly the file whose module changed', () => {
    file(join('src', 'sum.ts'), 'export const sum = (a: number, b: number): number => a + b + 0\n')
    const third = run()
    expect(third).toContain('vitest-result-cache: 1 of 2 files passed before at these inputs; running 1.')
  })

  it('never records a file that failed', () => {
    const failing = createFailingRepo()
    const execute = (): string => execFileSync(process.execPath, [vitestBin, 'run'], { cwd: failing, encoding: 'utf8', env: { ...process.env, VITEST_RESULT_CACHE_REVALIDATE: '0' } })
    const output = (call: () => string): string => {
      try {
        return call()
      } catch (error) {
        return String((error as { stdout?: string }).stdout ?? '')
      }
    }
    try {
      expect(output(execute)).toContain('vitest-result-cache: 0 of 1 files passed before at these inputs; running 1.')
      // A file that failed has no record, so the next run must run it again rather than let it pass.
      expect(output(execute)).toContain('vitest-result-cache: 0 of 1 files passed before at these inputs; running 1.')
    } finally {
      rmSync(failing, { recursive: true, force: true })
    }
  })

  it('stores one entry per project of a config that declares projects', () => {
    const projects = mkdtempSync(join(tmpdir(), 'vitest-result-cache-projects-'))
    try {
      mkdirSync(join(projects, 'tests'), { recursive: true })
      symlinkSync(join(packageRoot, 'node_modules'), join(projects, 'node_modules'))
      writeFileSync(join(projects, 'package.json'), JSON.stringify({ name: 'fixture-projects', private: true, type: 'module' }))
      writeFileSync(join(projects, 'tests', 'a.test.ts'), "import { expect, it } from 'vitest'\nit('a', () => { expect(1).toBe(1) })\n")
      writeFileSync(join(projects, 'tests', 'a.test.tsx'), "import { expect, it } from 'vitest'\nit('b', () => { expect(2).toBe(2) })\n")
      writeFileSync(
        join(projects, 'vitest.config.ts'),
        `import { defineConfig } from 'vitest/config'\nimport { withResultCache } from '${pathToFileURL(distIndex).href}'\n\nexport default withResultCache(defineConfig({ test: { projects: [\n  { test: { name: 'node', include: ['tests/**/*.test.ts'] } },\n  { test: { name: 'components', include: ['tests/**/*.test.tsx'], isolate: false } },\n] } }))\n`,
      )
      const env = { ...process.env, VITEST_RESULT_CACHE_REVALIDATE: '0' }
      const execute = (): string => execFileSync(process.execPath, [vitestBin, 'run'], { cwd: projects, encoding: 'utf8', env })
      expect(execute()).toContain('vitest-result-cache: 0 of 2')
      expect(execute()).toContain('vitest-result-cache: 2 of 2 files passed before at these inputs; running 0.')
      const keys = readdirSync(join(projects, '.vitest-result-cache', 'results'))
      expect(keys.length).toBe(2)
    } finally {
      rmSync(projects, { recursive: true, force: true })
    }
  })
})