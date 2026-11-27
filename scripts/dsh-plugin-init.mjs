#!/usr/bin/env node
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { bootstrap, bootstrapFlags } from './dsh/bootstrap.mjs';

try {
  const result = await bootstrap({ directory: path.join(process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh'), 'factory-overlays'),
    plugin: fileURLToPath(new URL('../dsh/index.mjs', import.meta.url)), id: 'project-agent-factory', ...bootstrapFlags(process.argv.slice(2)) });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
