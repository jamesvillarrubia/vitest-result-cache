# Gaps against `testcache` (`tc`)

`tc` (github.com/chsotelo/testcache) and this package solve the same problem with different
inputs. This file lists what `tc` records that this package does not, so the difference is
tracked rather than rediscovered.

Status as of 0.1.1 / format `vitest-result-cache/2`.

## Fixed here

| Gap | What `tc` does | What this package does now |
| --- | --- | --- |
| Environment reads | Proxies `process.env` and records every key a test read | Same proxy in `src/recorder.ts`; each name becomes an `env:` input, hashed, never stored raw |
| Snapshot files | Records `<dir>/__snapshots__/<file>.snap` present or absent | Same candidate path, plus the file's content once it exists. Snapshot mtimes are exempt from the during-the-run check because the first run writes the file |
| `__mocks__` candidates | Records the mock path a factory-less `vi.mock` could resolve to | Every `__mocks__` directory in the test's closure is recorded as a listing, so creating a mock file invalidates the record |
| `import.meta.glob` | Hashes the matched file list and compares it before and after the run | A closure that mentions `import.meta.glob` is never cached. Pattern-aware recording is the follow-up |

The first three were false passes in 0.1.0: a changed variable, snapshot or mock file replayed
the old result. `tests/integration/gaps.test.ts` holds one case per gap, and each case fails
against 0.1.0.

## Open

| Gap | What `tc` does | Cost here |
| --- | --- | --- |
| `verify` command | Re-runs every recorded test with the cache off, before a merge | Medium. The store and the quarantine list already exist; the command needs a Vitest invocation with records disabled and a comparison |
| `explain` | Prints why a file was not stored | Small. `verbose` covers part of it; a per-file result needs the sequencer to return reasons instead of dropping silently |
| `doctor` | Checks that the preload, hooks and shims are installed | Small. This package has no preload or shim, so the check is "is the sequencer active and is the store writable" |
| Coverage-based deps | V8 precise coverage, so an imported module that never ran is not an input | Large. The static module graph plus `node:fs` reads is over-inclusive, which costs re-runs and cannot hide a change |
| Comment and type stripping | Hashes JS/TS after removing comments and top-level type-only statements | Medium. Needs a lexer; a wrong strip is a false pass, so it has to fail closed |
| Sharded runs | Caches each shard | Medium. The sequencer currently turns the cache off for `--shard`, which is safe and slower |
| Run log and anomaly codes | `runs.jsonl` with codes for corrupt entries, internal errors and refusals | Small to medium. Useful for a machine-wide install, less so for one repository |
| Zero-Node replay | `vitest list` discovery cache, so a full replay starts no Node | Medium. This package still starts Vitest to discover files |
| Glob patterns | Records the matched listing | Medium. Needs pattern parsing, including braces and `**`, plus a recursive listing hash |
| Remote store | Not in `tc` either | Small. The `ResultStore` port exists; a Redis implementation is about 80 lines |

## Where this package is ahead

`tc` refuses a config with `test.projects` or `isolate: false`. Both work here, and the
project name is part of the key. `tc` also has no cross-branch history per key: its
dependency record holds variants, but its entry does not. The local store here keeps eight
entries per key, bounded by bytes.