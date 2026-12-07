#!/usr/bin/env node
// stdio entry for the test server.
//   --crash-on-start   write to stderr and exit 1 before speaking MCP
//   --hang-on-start    never answer initialize
//   --http <port>      serve over HTTP instead and print the URL on stdout

import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createTestServer, startHttpServer } from './server.mjs';

const args = process.argv.slice(2);

if (args.includes('--crash-on-start')) {
  process.stderr.write('boom: TEST_API_KEY is not set\n');
  process.exit(1);
}

if (args.includes('--hang-on-start')) {
  process.stderr.write('starting, but never answering\n');
  process.stdin.resume();
} else if (args.includes('--http')) {
  const port = Number(args[args.indexOf('--http') + 1] ?? 0);
  const { url } = await startHttpServer({ port, token: process.env.TEST_TOKEN });
  process.stdout.write(`${url}\n`);
} else {
  process.stderr.write('probe-test-server ready on stdio\n');
  serveStdio(() => createTestServer(), {
    onerror: (error) => process.stderr.write(`[probe-test-server] ${error}\n`),
  });
}
