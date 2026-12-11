<div align="center">

# mcpOS Probe

**Test any MCP server from CI.**

Start a server, run `initialize` and `tools/list`, call tools with fixtures you write,
and diff the result against a saved snapshot. The build fails when a tool disappears,
a schema changes or a call stops returning what it used to.

[![npm](https://img.shields.io/npm/v/@patchbowl/mcpos-probe.svg)](https://www.npmjs.com/package/@patchbowl/mcpos-probe)
![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Node](https://img.shields.io/badge/node-%3E%3D20-green.svg)
![MCP SDK](https://img.shields.io/badge/MCP%20SDK-v2-black.svg)

</div>

---

Open source (MIT), from [Patchbowl](https://patchbowl.dev). Part of the
[mcpOS](https://github.com/PatchBowl/mcpos) family: mcpOS uses this library for `mcpos test`.

> Status: [v0.1.0](https://github.com/PatchBowl/mcpos-probe/releases/tag/v0.1.0), on npm as
> [`@patchbowl/mcpos-probe`](https://www.npmjs.com/package/@patchbowl/mcpos-probe).

## What it checks

- **It starts and speaks MCP.** stdio (any command) or streamable HTTP (any URL, with headers).
- **The handshake.** Protocol version, server info, capabilities and instructions, with timings.
- **What it offers.** `tools/list` always; `resources/list` and `prompts/list` when the server advertises them.
- **What the tools do.** Fixtures call tools with arguments and check the result: no error, `isError`, a JSON subset, text that contains a string or matches a regex.
- **That nothing broke.** A stable, sorted JSON snapshot of tool names, descriptions, schemas and fixture results. `check` fails on a removed tool, a changed schema or a failed expectation.

## Quick start

Run it with `npx`, or add it to your project:

```bash
npm install --save-dev @patchbowl/mcpos-probe
```

Probe a server with no config at all:

```bash
npx @patchbowl/mcpos-probe -- node dist/index.js
npx @patchbowl/mcpos-probe --url http://localhost:3000/mcp -H "Authorization: Bearer $TOKEN"
```

For CI, add a `probe.yaml` next to your server:

```yaml
server:
  command: node
  args: [dist/index.js]

fixtures:
  - name: greet says hello
    tool: greet
    arguments: { name: Ada }
    expect:
      contains: "Hello, Ada"
```

Write the snapshot once and commit it:

```bash
npx @patchbowl/mcpos-probe update
git add probe.yaml mcpos-probe.snapshot.json
```

Then run `check` in CI:

```bash
npx @patchbowl/mcpos-probe check --junit reports/mcpos-probe.xml
```

When a change breaks the server, `check` says exactly what moved (this is the example config
in `examples/`, run against a server whose `add` tool changed):

```
mcpOS Probe 0.1.0
Target   node ../test/server/stdio.mjs (stdio)
Server   probe-test-server 1.2.3
Protocol 2025-11-25

Probe
  ✓ initialize      110 ms
  ✓ tools/list      4 ms  6
  ✓ resources/list  1 ms  1
  ✓ prompts/list    1 ms  1

Tools (6)
  add, crash, echo, fail, now, slow

Fixtures
  ✓ echo repeats text (echo)  8 ms
  ✗ add returns a sum (add)  1 ms
      expected success, but the tool returned isError: true: "Input validation error: Invalid arguments for tool add: b: Invalid input: expected string, received number"
      match: result.structuredContent: missing (expected {"sum":5})
      expected text to match /sum is \d+/i, got "Input validation error: Invalid arguments for tool add: b: Invalid input: expected string, received number"
  ✓ fail reports a tool error (fail)  1 ms
  ✓ now returns a timestamp (now)  2 ms

Snapshot examples/mcpos-probe.snapshot.json
  ✗ input schema changed: add
      properties.b.type: "number" -> "string"
  ! fixture result changed: add returns a sum
      result.content[0].text: "The sum is 5." -> "Input validation error: Invalid arguments for tool add: b: Invalid input: ex...
      result.isError: (none) -> true
      result.structuredContent: {"sum":5} -> (none)

Server stderr (last lines):
  | probe-test-server ready on stdio

If these changes are intended, run "mcpos-probe update" and commit the snapshot.
Warnings do not fail the check. Pass --strict to fail on them too.

FAIL 3/4 fixtures passed, 1 snapshot error, 1 warning, 132 ms
```

## Commands

| Command | What it does | Fails when |
|---|---|---|
| `mcpos-probe` or `mcpos-probe probe` | Probe and run fixtures | a fixture fails |
| `mcpos-probe check` | Probe, run fixtures and compare with the snapshot | a fixture fails, a tool was removed, a schema changed (and, with `--strict`, any warning) |
| `mcpos-probe update` | Probe, run fixtures and write the snapshot | a fixture fails (the snapshot is not written unless you pass `--force`) |

### Options

| Option | Meaning |
|---|---|
| `-- <command> [args...]` | Start a stdio server. Overrides `server` in the config. |
| `--url <url>` | Connect to a streamable HTTP server. |
| `-H, --header "Name: value"` | HTTP header. Repeatable. |
| `-e, --env KEY=VALUE` | Environment variable for a stdio server. Repeatable. |
| `--cwd <dir>` | Working directory for a stdio server. |
| `-c, --config <file>` | Config file. Default: `probe.yaml`, then `mcpos-probe.yaml`. |
| `-s, --snapshot <file>` | Snapshot file. Default: `mcpos-probe.snapshot.json` next to the config. |
| `--strict` | `check`: fail on warnings too. |
| `--force` | `update`: write the snapshot even when a fixture fails. |
| `--timeout <ms>` | Timeout for every step. |
| `--json` | Print the result as JSON instead of text. |
| `--junit <file>` | Also write a JUnit XML report. |
| `--no-color` | No colours. `NO_COLOR` and `FORCE_COLOR` work too. |

### Exit codes

| Code | Meaning |
|---|---|
| `0` | Everything passed. |
| `1` | A test failed: a fixture, or the snapshot check. |
| `2` | The probe could not run: bad config, missing snapshot, the server did not start, a step timed out. |

## `probe.yaml` reference

```yaml
# The server to test. The command line (-- <command> or --url) overrides this.
server:
  # stdio: a command, its arguments, extra environment and working directory.
  command: node
  args: [dist/index.js, --verbose]
  env:
    API_KEY: ${API_KEY}             # from the environment; fails if unset
    LOG_LEVEL: ${LOG_LEVEL:-warn}   # with a default
  cwd: .                            # relative to this file; default: this file's directory

  # HTTP: use url (and headers) instead of command.
  # url: https://mcp.example.com/mcp
  # headers:
  #   Authorization: Bearer ${MCP_TOKEN}

# Where the snapshot lives, relative to this file.
snapshot: mcpos-probe.snapshot.json

# Make check fail on warnings (new tools, changed descriptions, changed results).
strict: false

# Per-step timeouts in milliseconds. These are the defaults.
timeouts:
  connect: 30000   # start the server and initialize
  list: 10000      # each of tools/list, resources/list, prompts/list
  call: 30000      # each fixture call

fixtures:
  - name: add returns a sum        # optional, defaults to the tool name; must be unique
    tool: add                      # required
    arguments: { a: 2, b: 3 }      # optional
    timeout: 5000                  # optional, overrides timeouts.call
    snapshot: true                 # optional; false keeps this result out of the snapshot
    expect:                        # optional; with no expect the call must simply succeed
      isError: false               # default false: the call must succeed without isError
      match:                       # the result must contain this JSON (see below)
        structuredContent: { sum: 5 }
      contains: "The sum is 5"     # a string or a list; each must appear in the text
      matches: '/sum is \d+/i'     # a regex or a list; use /pattern/flags for flags

  - name: bad input is reported
    tool: add
    arguments: { a: "x" }
    expect:
      isError: true                # the tool must return isError: true
```

**Environment variables.** `${NAME}` and `${NAME:-default}` work in every `server` field
(command, args, env, cwd, url, headers). An unset variable without a default is a config error,
so a missing CI secret fails loudly instead of sending an empty token.

**The text.** `contains` and `matches` check the text of every `text` content item, joined with
newlines.

**`match` rules.** `match` is compared with the whole `CallToolResult` (`content`,
`structuredContent`, `isError`). Objects may have extra keys. Arrays must have the same length,
and each item must match. Other values must be equal. This is the same rule as Jest's and
Vitest's `toMatchObject`.

**Typos are errors.** Unknown keys fail with a suggestion, for example
`fixtures[0]: unknown key "argument" (did you mean "arguments"?)`.

## Snapshots

`update` writes a JSON file with:

- each tool's name, title, description, input schema, output schema and annotations;
- each fixture's result (unless the fixture sets `snapshot: false`).

Keys and lists are sorted, `_meta` fields are removed, and the order of `required` lists does not
matter, so the file only changes when the server does. Timings, the server version and the
protocol version are not stored.

`check` compares a fresh probe with the saved file:

| Change | Result |
|---|---|
| Tool removed | Error |
| Input or output schema changed | Error |
| Fixture expectation failed | Error |
| Tool added | Warning (error with `--strict`) |
| Description, title or annotations changed | Warning (error with `--strict`) |
| Fixture result changed, fixture added or removed | Warning (error with `--strict`) |

For a schema change the output names the exact fields, for example
`properties.b.type: "number" -> "string"`. When a change is intended, run `update` and commit
the new snapshot.

## GitHub Action

```yaml
name: MCP
on: [push, pull_request]
jobs:
  probe:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - run: npm ci && npm run build
      - uses: PatchBowl/mcpos-probe@v0.1.0
        with:
          command: check
          junit: reports/mcpos-probe.xml
        env:
          API_KEY: ${{ secrets.API_KEY }}
```

| Input | Default | Meaning |
|---|---|---|
| `command` | `check` | `probe`, `check` or `update` |
| `config` | | Config file (default `probe.yaml`, then `mcpos-probe.yaml`) |
| `snapshot` | | Snapshot file |
| `strict` | `false` | Fail on warnings |
| `junit` | | Write JUnit XML to this path |
| `json` | `false` | Print JSON instead of text |
| `timeout` | | Timeout for every step, in ms |
| `args` | | Extra arguments, for example `-- node dist/index.js` |
| `working-directory` | `.` | Where to run |
| `node-version` | `22` | Node to set up; empty to use the runner's |

The output `exit-code` is `0`, `1` or `2`. The action builds mcpOS Probe from the source at the
ref you pin.

## Library

```ts
import { check, probe, renderTerminal } from '@patchbowl/mcpos-probe';

const report = await probe({
  server: { command: 'node', args: ['dist/index.js'] },
  timeouts: { connect: 10_000 },
});
console.log(report.serverInfo, report.tools.map((t) => t.name), report.steps);

const result = await check({
  server: { url: 'http://localhost:3000/mcp', headers: { Authorization: 'Bearer x' } },
  fixtures: [{ name: 'echo', tool: 'echo', arguments: { text: 'hi' } }],
  snapshot: 'mcpos-probe.snapshot.json',
});
process.stdout.write(renderTerminal(result));
process.exitCode = result.exitCode;
```

`probe()`, `run()`, `check()` and `update()` do not throw when a server misbehaves. A server
that will not start, fails a step or times out comes back with `ok: false` (or `status: 'error'`)
and a `failure` naming the step, plus the last lines of its stderr. Also exported: `loadConfig`,
`buildSnapshot`, `diffSnapshots`, `renderJson`, `renderJunit` and all the types.

## Requirements

Node.js 20 or later. mcpOS Probe uses the official MCP TypeScript SDK client
(`@modelcontextprotocol/client`, v2), so it speaks every protocol version the SDK supports.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Use it in any CI, for any server.
