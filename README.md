# vitest-result-cache

A Vitest test file that passed before is skipped when every file it read still hashes the same. Edit one module and only the test files that read it run again.

The cache is per file, not per task. It records what each test file actually touched: the modules it imported, the fixtures it opened through `node:fs`, the directories it listed, the paths whose existence it checked, and the environment variables it read. Change one of those and the record stops matching.

```text
$ pnpm vitest run
vitest-result-cache: 0 of 2 files passed before at these inputs; running 2.
 ✓ tests/sum.test.ts (1 test) 2ms
 ✓ tests/one.test.ts (1 test) 1ms

$ pnpm vitest run
vitest-result-cache: 2 of 2 files passed before at these inputs; running 0.
```

## Install

```bash
pnpm add -D vitest-result-cache
```

Vitest 5 and Node 20 or newer.

## Use

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config'
import { withResultCache } from 'vitest-result-cache'

export default withResultCache(defineConfig({
  test: { include: ['tests/**/*.test.ts'] },
}))
```

`withResultCache` returns the config it was given, with three additions: the sequencer that drops cached files, the reporter that writes records, and the setup file that records what each file read.

### Projects

```ts
export default withResultCache(defineConfig({
  test: {
    projects: [
      { test: { name: 'node', include: ['tests/**/*.test.ts'] } },
      { test: { name: 'components', include: ['tests/**/*.test.tsx'], isolate: false } },
    ],
  },
}))
```

Every project object gets the setup file, and the project name is part of the key, so one file in two projects keeps two records. `isolate: false` is supported: a module evaluated once still counts as an input of every file in that worker.

A project named by a string path cannot be patched from here. Add the setup file yourself:

```ts
import { resultCacheSetup } from 'vitest-result-cache'
// { test: { setupFiles: [resultCacheSetup()] } }
```

### Options

```ts
withResultCache(config, {
  dir: '.vitest-result-cache',
  env: ['DEPLOY_TARGET'],
  globalFiles: ['package.json', 'pnpm-lock.yaml', 'vitest.config.ts'],
})
```

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | `false` leaves the config untouched. |
| `dir` | `.vitest-result-cache` | Relative paths stay inside the repository; absolute paths are taken as given. |
| `shared` | `false` | `true` puts the store in the clone's main checkout, so every worktree shares it. |
| `env` | `[]` | Environment variable names whose values invalidate every record. |
| `globalFiles` | package, lockfile, `.nvmrc`, `vitest.config.*`, `vite.config.*`, `tsconfig.json` | Files hashed into every key. |
| `ignore` | `[]` | Repo-relative prefixes that never become inputs. |
| `maxEntriesPerKey` | `8` | Entries kept per key, newest first. Bounds the read a lookup does. |
| `maxBytes` | 1 GiB | Size the store is swept down to; `0` turns the sweep off. |
| `revalidateRate` | `0.02` | Fraction of hits re-run to catch a flaky test. |
| `store` | local | A `ResultStore` implementation, for a shared or remote store. |
| `verbose` | `false` | One line per refusal. |

### Environment

| Variable | Effect |
| --- | --- |
| `VITEST_RESULT_CACHE=0` | Turns the cache off for one run. |
| `VITEST_RESULT_CACHE_DIR` | Overrides `dir`. |
| `VITEST_RESULT_CACHE_REVALIDATE` | Overrides `revalidateRate` (0 to 1). |
| `VITEST_RESULT_CACHE_VERBOSE=1` | Turns `verbose` on. |
| `VITEST_RESULT_CACHE_SELECTED` | A file to append the repo-relative paths this run kept. |

## When a file is not cached

A pass is stored only when the record can vouch for it. A file is run but not stored when it:

- spawns a child process, opens a socket, or globs a directory the recorder cannot list. One exception: a `git` child started without a shell, in a directory outside the repository, naming no path inside it, reads only its own temporary directory.
- contains `import.meta.glob`. Vite resolves the pattern at transform time, so the matched files are never read by the test and the recorder cannot see them.
- fails, or is skipped.
- changed one of its inputs during the run, or an input's mtime is newer than the run start. A snapshot file is exempt: the first run writes it.
- ran in a run with an unhandled error.
- ran under `-t`, `--update`, `--shard`, `--coverage`, `--no-cache`, or `VITEST_RESULT_CACHE=0`.

Run with `verbose` to see the reason for each refusal.

## Safety

- The package writes only under the cache directory.
- It removes only two shapes inside that directory: `results/<32 hex characters>/` and `runs/<pid>-<timestamp>/`. Every key is checked against that pattern before it reaches the filesystem, and every run directory is checked against a name the package itself makes.
- No network access, no telemetry, no config file reads, no credentials, no `postinstall`, no `PATH` changes.
- Environment values are hashed. A cache entry records the hash of a variable's value, never the value itself.
- Every internal failure is caught: a broken record, a failed write, or an unwritable store leaves the run as plain Vitest.
- A file that fails a sampled re-run loses its record and is quarantined until it passes again.
- `withResultCache` sets `passWithNoTests`, because a run whose every file was replayed runs no tests at all.

## CI

Save the record set on the branch every PR starts from, and restore it in the PR job:

```yaml
- uses: actions/cache/restore@v4
  with:
    path: .vitest-result-cache/results
    key: test-results-${{ runner.os }}-${{ github.sha }}
    restore-keys: test-results-${{ runner.os }}-
- run: pnpm vitest run
```

On a push to your main branch, run the whole suite and save the directory with `actions/cache/save` under the same key prefix. A PR then restores the newest set and replays every file whose inputs its diff did not touch.

To run the whole suite when a diff reaches a file that can change any test, and the recorded subset otherwise:

```ts
import { execFileSync } from 'node:child_process'
import { parseNameStatusZ, selectTests } from 'vitest-result-cache'

const diff = execFileSync('git', ['diff', '--name-status', '--no-renames', '-z', 'origin/main...HEAD'], { encoding: 'utf8' })
const selection = selectTests(parseNameStatusZ(diff))
// 'all': run every file with the records off. 'recorded': run with the records on.
```

`DEFAULT_GLOBAL_GLOBS` covers lockfiles, config files, TypeScript and Babel config, and workflow files. Pass your own list as the second argument.

## Limits

- Vitest 5 only, for now.
- Environment variables are tracked by name when a test reads them, and the value is hashed. A variable read while the config loads, before any test file is active, still belongs in `env`.
- Reads outside the repository are not tracked, and neither are reads under `node_modules` beyond the lockfile and the install marker.
- A flaky test that passes 98 runs out of 100 keeps its record between re-checks. Raise `revalidateRate` if that matters more than the speed.
- A store shared by several worktrees (`shared: true`) keeps content-keyed records, so a file edited in one worktree never matches a record from another.

## Status

`0.x`. The entry format carries a version string, and a format change makes every old record a miss rather than a wrong answer.

## License

Apache-2.0.