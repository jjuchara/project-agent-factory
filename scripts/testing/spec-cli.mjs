#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { matchSpecification, runSpecification } from '../../services/test/specification/index.mjs';
export * from '../../services/test/specification/index.mjs';
export { checkCoverage } from './bdd.mjs';

export async function main(argv = process.argv.slice(2)) {
  const match = matchSpecification(argv);
  if (!match) throw new Error('Unknown specification command');
  const result = await runSpecification(match.legacy, match.args);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (result.valid === false) process.exitCode = 1;
  return result;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => { process.stderr.write(`[bdd-specification] ${error.message}\n`); process.exitCode = 1; });
}
