# Contributing to mcpOS Probe

Thanks for being here. mcpOS Probe is small and early, and the people who show up first shape it.

## Ways to help

- **Point it at your server and break it.** File an issue with the server, your `probe.yaml` and what happened.
- **Improve the docs.** If something in the README tripped you up, a PR that fixes it is very welcome.
- **Bigger features.** Open an issue first so we can agree on the approach before you write code.

## How we work

- **Issues before code** for anything bigger than a typo.
- **Small PRs.** One thing per PR.
- **Tests with every change.** A bug fix comes with a test that fails without it.
- **Be kind.** We follow the mcpOS [code of conduct](https://github.com/PatchBowl/mcpos/blob/main/CODE_OF_CONDUCT.md).

## Development setup

You need Node.js 22 or later to develop (the build and test tools need it). The published CLI
runs on Node.js 20 or later.

```bash
npm install
npm run lint        # Biome: lint and format check
npm run format      # Biome: fix formatting and import order
npm run typecheck   # TypeScript, strict
npm test            # build, then run Vitest
npm run build       # tsup: dist/cli.js and dist/index.js
```

Run the CLI from a clone:

```bash
npm run build
node dist/cli.js check -c examples/probe.yaml
node dist/cli.js -- node test/server/stdio.mjs
```

## Layout

| Path | What it holds |
|---|---|
| `src/cli.ts` | The `mcpos-probe` command: argument parsing, output, exit codes |
| `src/index.ts` | The library entry point |
| `src/probe.ts` | Connect over stdio or HTTP, run the probe steps and fixtures |
| `src/check.ts` | `run`, `check` and `update`: turn a probe into a pass, fail or error |
| `src/config.ts` | `probe.yaml` loading and the Zod schema |
| `src/expectations.ts` | Fixture expectations |
| `src/snapshot.ts` | Snapshot building, reading, writing and diffing |
| `src/reporters/` | Terminal, JSON and JUnit output |
| `test/server/` | A small MCP server the tests run against (stdio and HTTP) |
| `examples/` | Example configs, including one for `server-everything` |
| `action.yml` | The GitHub Action |

## Tests

Tests use Vitest and run against the real test server in `test/server/`, over stdio, over HTTP,
and in crash modes (`--crash-on-start`, `--hang-on-start`, and a `crash` tool). The CLI tests
spawn the built `dist/cli.js`, so `npm test` builds first.

`TEST_SERVER_VARIANT` changes the test server's tools (`removed`, `added`, `schema`,
`description`) so snapshot diffs can be tested.

CI runs lint, type check and tests on Ubuntu, macOS and Windows with Node 22 and 24, runs the
built CLI on Node 20, runs the GitHub Action, and probes `@modelcontextprotocol/server-everything`.

## Releasing

npm publishing uses trusted publishing from `.github/workflows/publish.yml`, so no npm token is
stored anywhere.

1. Bump `version` in `package.json` in a PR and merge it.
2. Create a GitHub release with a tag that matches, for example `v0.2.0`.
3. Publishing the release runs the Publish workflow, which checks the tag matches
   `package.json`, runs the checks and publishes with provenance.

If the Publish run for a release fails, fix the cause and run the Publish workflow by hand with
that tag. npm never accepts the same version twice, so a version that did publish needs a new
version and tag.

The trusted publisher is set in the package's settings on npmjs.com: owner `PatchBowl`, repository
`mcpos-probe`, workflow `publish.yml`, no environment.

## Style

- No em dashes in code, comments, docs, commits or PR text. Use commas, colons, parentheses or
  separate sentences.
- Write "Patchbowl" in prose. The GitHub organisation is `PatchBowl`.
- Error messages say what is wrong and how to fix it.

## Licensing

mcpOS Probe is [MIT](LICENSE). By contributing, you agree your contributions are licensed under
the same terms.
