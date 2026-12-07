#!/usr/bin/env node
// This file is always the entry point. Do not compare argv[1] with the module
// path here: the command can run through a symlink, where the two differ.
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createServerFactory } from './composition.js';
import { loadConfig } from './config.js';

const EXIT_GRACE_MS = 1_000;

function main(): void {
  const handle = serveStdio(createServerFactory(loadConfig(process.env)), {
    // Name only: a transport error message can quote the payload.
    onerror: (error) => console.error(`devdigest-mcp: transport error (${error.name})`),
  });

  // Closing aborts calls in flight, after which the process ends by itself. The
  // timer only fires if something still holds it open.
  const stop = (): void => {
    void handle.close();
    setTimeout(() => process.exit(), EXIT_GRACE_MS).unref();
  };
  process.stdin.once('end', stop);
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

// The client may close its end of stderr. Without a listener the next log line
// would end the process with EPIPE, so a lost diagnostic is ignored.
process.stderr.on('error', () => {});

try {
  main();
} catch (error) {
  // Only configuration can fail here, and its messages never repeat a value.
  console.error(`devdigest-mcp: ${error instanceof Error ? error.message : 'could not start'}`);
  process.exitCode = 1;
}
