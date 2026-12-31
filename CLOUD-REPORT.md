# CarvePress on carve-js 0.2.5

- Release PR: 174, branch `release/0.2.4`. Its head was still `d2870ca`, as the brief expected.
- Result branch: `prep025/carve-press`, based on that head. Code commit: `152e90e`. This report is the commit after it.
- CI result: none. No pull request or workflow run was started from here.
- Start gate: `npm view @markup-carve/carve@0.2.5 version --prefer-online` printed `0.2.5`.

## What changed

- `package.json`: `@markup-carve/carve` from 0.2.4 to 0.2.5, exact.
- `package-lock.json`: the root dependency, and `version`, `resolved` and `integrity` of `@markup-carve/carve`. Nothing else. The npm cache was fresh.
- `docs/guide/writing-content.crv:114`: the engine version in the example.
- `test/import.test.ts`: one new test for the table with an unsized column before a sized one.

No source code changed. The grammars pin (0.2.10), the package version, the spec ref in `ci.yml`, the divergence list, `configuration.crv` and `CHANGELOG.md` are untouched.

## Tests

Node.js 22.24.0, npm 10.9.9, Linux.

| Command | Result |
|---|---|
| new test on engine 0.2.4 | fails as it should: 1 failed, 32 passed in `test/import.test.ts` |
| `npm run typecheck` | exit 0 |
| `npm run build` | exit 0 |
| `node tools/no-git-dependencies.mjs` | exit 0, all 8 dependencies resolve from the registry |
| the five targeted test files on 0.2.5 | 88 passed in 5 files |
| `npm run docs:build` | exit 0, 28 pages; the site prints carve-js `0.2.5` |
| `tools/conformance-through-engine.mjs` as in `ci.yml`, spec at `b95d5dd1` | exit 0; documents=1438, skipped=224, wrong=3: CC-9087, CC-9088, CC-9089 |
| full suite (extra, as root) | 732 passed, 1 failed, 1 skipped (734) |
| `discover`, `outputs` and `import` tests as an unprivileged user | 108 passed in 3 files |

The one failure of the full suite is `reports an unreadable directory as a BuildError` in `test/discover.test.ts`. It uses `chmod 000`, which root ignores, and this container runs as root. The skipped test, in `test/outputs.test.ts`, skips itself for root. Both pass as an unprivileged user (last row).

The repository has no lint script, so no lint ran. Node.js 20, which CI also tests, was not run.

## Repro

In a new folder with the input from the brief in `old/index.html`:

```
$ node dist/cli.js import old --from html --out out
old/index.html field-unspellable (degraded) - Carve source cannot spell the field columns of a table node here
carve-press: imported 1 page(s), copied 0 file(s), skipped 0; 1 finding(s) lost or degraded content
$ cat out/index.crv
| a | b |
```

The CLI was called as `../dist/cli.js` from inside that folder.

The same on engine 0.2.4:

```
old/index.html field-unspellable (degraded) - Carve source cannot spell the field attrs of a table node here
old/index.html field-unspellable (degraded) - Carve source cannot spell the field columns of a table node here
carve-press: imported 1 page(s), copied 0 file(s), skipped 0; 2 finding(s) lost or degraded content
\{widths=,30}
| a | b |
```

Pass: no `{widths=` line in either form, the file starts with the row, and the column loss is reported once.

## Points that did not match the brief

- `npx vitest run --maxWorkers=2` alone stops here before any test, with `options.minThreads and options.maxThreads must not conflict`. The container has 4 CPUs, and vitest 2.1.9 takes a higher minimum from that. All runs used `--minWorkers=1 --maxWorkers=2`.
- `docs/guide/writing-content.crv:114` is only the example. Line 119 prints the version from `VERSION` in `carve-press.config.ts:102`, so the site follows the installed engine by itself. The example was updated as asked.

All other lines and line numbers matched. The tag 0.2.5 of carve-js names spec commit `b95d5dd1d2c14bb4a4bb9f4932947162836a88fa`, and so does the spec tag 0.2.4. carve-rs was not checked.

## Still open, for the coordinator

- Bring this branch into the release branch without this file, and read the CI result there.
- The next carve-grammars version, which the brief leaves for later.
- PR body: the section "Known issue in the engine" (carve-js#7077) no longer holds. Remove it through the API and name engine 0.2.5 under "Pins".
- CHANGELOG lines 7 and 32 and the draft notes (intro and the GHSA line) name Carve 0.2.4. Proposed: "built on carve-js 0.2.5" in the intro; line 11 ("the HTML parser of Carve 0.2.4") may stay.
- No Fixes line for carve-js#7077: no released version carried engine 0.2.4.

DONE
