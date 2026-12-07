# mcpOS Probe

**Test any MCP server from CI.**

mcpOS Probe starts an MCP server, runs `initialize` and `tools/list`, calls tools
with fixtures you write, and diffs the result against a saved snapshot. It fails
the build when a tool disappears, a schema changes or a call stops returning what
it used to.

Open source (MIT), from [Patchbowl](https://patchbowl.dev). Part of the
[mcpOS](https://github.com/PatchBowl/mcpos) family.

Work in progress: there is no release yet.
