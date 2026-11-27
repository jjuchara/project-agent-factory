#!/usr/bin/env node
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { bootstrap, bootstrapFlags } from './opencode/bootstrap.mjs';

try {
  const result = await bootstrap({
    configDirectory: path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'opencode'),
    pluginDirectory: fileURLToPath(new URL('../opencode', import.meta.url)),
    ...bootstrapFlags(process.argv.slice(2)),
  });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
