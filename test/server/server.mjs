// A small MCP server used by the tests. Plain JavaScript so it runs on any
// supported Node version without a build step.
//
// Variants (TEST_SERVER_VARIANT) change the tool list so snapshot diffs can be
// tested: "removed" drops echo, "added" adds ping, "schema" changes add.b to
// a string, "description" rewords echo.

import { createServer as createHttpServer } from 'node:http';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

export function createTestServer(variant = process.env.TEST_SERVER_VARIANT ?? '') {
  const server = new McpServer(
    { name: 'probe-test-server', version: '1.2.3' },
    { instructions: 'A server for testing mcpOS Probe.' },
  );

  if (variant !== 'removed') {
    server.registerTool(
      'echo',
      {
        description: variant === 'description' ? 'Repeats text back.' : 'Echoes the text back.',
        inputSchema: z.object({ text: z.string().describe('Text to echo') }),
        annotations: { readOnlyHint: true },
      },
      async ({ text }) => ({ content: [{ type: 'text', text: `echo: ${text}` }] }),
    );
  }

  server.registerTool(
    'add',
    {
      description: 'Adds two numbers.',
      inputSchema: z.object({
        a: z.number().describe('First number'),
        b:
          variant === 'schema'
            ? z.string().describe('Second number')
            : z.number().describe('Second number'),
      }),
      outputSchema: z.object({ sum: z.number() }),
    },
    async ({ a, b }) => {
      const sum = a + Number(b);
      return {
        content: [{ type: 'text', text: `The sum is ${sum}.` }],
        structuredContent: { sum },
      };
    },
  );

  server.registerTool(
    'fail',
    { description: 'Always returns a tool error.', inputSchema: z.object({}) },
    async () => ({ content: [{ type: 'text', text: 'it failed on purpose' }], isError: true }),
  );

  server.registerTool(
    'slow',
    {
      description: 'Waits before answering.',
      inputSchema: z.object({ ms: z.number().int().min(0).max(60_000) }),
    },
    async ({ ms }) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return { content: [{ type: 'text', text: `waited ${ms} ms` }] };
    },
  );

  server.registerTool(
    'crash',
    { description: 'Exits the process (stdio only).', inputSchema: z.object({}) },
    async () => {
      process.stderr.write('crash tool called, exiting\n');
      setTimeout(() => process.exit(3), 10);
      return new Promise(() => {});
    },
  );

  server.registerTool(
    'now',
    { description: 'Returns the current time.', inputSchema: z.object({}) },
    async () => ({ content: [{ type: 'text', text: new Date().toISOString() }] }),
  );

  if (variant === 'added') {
    server.registerTool(
      'ping',
      { description: 'Answers pong.', inputSchema: z.object({}) },
      async () => ({ content: [{ type: 'text', text: 'pong' }] }),
    );
  }

  server.registerResource(
    'readme',
    'test://readme',
    { description: 'A static readme.', mimeType: 'text/plain' },
    async (uri) => ({ contents: [{ uri: uri.href, text: 'hello' }] }),
  );

  server.registerPrompt(
    'greet',
    { description: 'Greets someone.', argsSchema: z.object({ name: z.string() }) },
    ({ name }) => ({
      messages: [{ role: 'user', content: { type: 'text', text: `Say hi to ${name}` } }],
    }),
  );

  return server;
}

/**
 * Serves the test server over streamable HTTP on 127.0.0.1.
 * When `token` is set, requests without `x-test-token: <token>` get a 401.
 * Resolves with the URL and a close function.
 *
 * @param {{ port?: number, token?: string, variant?: string }} [options]
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
export async function startHttpServer({ port = 0, token, variant } = {}) {
  const handler = createMcpHandler(() => createTestServer(variant));
  const http = createHttpServer(async (req, res) => {
    try {
      if (token && req.headers['x-test-token'] !== token) {
        res.writeHead(401, { 'content-type': 'text/plain' }).end('missing or wrong x-test-token');
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) for (const v of value) headers.append(key, v);
        else if (value !== undefined) headers.set(key, value);
      }
      const request = new Request(`http://127.0.0.1${req.url ?? '/'}`, {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
      });
      const response = await handler.fetch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) {
        for await (const chunk of response.body) res.write(chunk);
      }
      res.end();
    } catch (error) {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(error));
    }
  });
  await new Promise((resolve) => http.listen(port, '127.0.0.1', resolve));
  const address = http.address();
  const url = `http://127.0.0.1:${address.port}/mcp`;
  return {
    url,
    close: async () => {
      await handler.close();
      http.closeAllConnections();
      await new Promise((resolve) => http.close(resolve));
    },
  };
}
