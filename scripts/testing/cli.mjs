#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { executionTypes, matchExecution, runExecution } from './execution.mjs';
import { matchSpecification, runSpecification } from './specification-cli.mjs';

export async function main(argv = process.argv.slice(2)) {
  const specification = matchSpecification(argv);
  const match = specification ?? matchExecution(argv);
  if (!match) throw new Error('Unknown testing command');
  const { legacy, args } = match;
  const type = args.lastIndexOf('--type');
  const execution = legacy === 'validate-data' && type >= 0 && executionTypes.includes(args[type + 1]);
  // The legacy execution CLI accepted --root for shared commands but resolved inputs from cwd.
  const sharedArgs = ['inspect-bdd', 'validate-data'].includes(legacy)
    ? args.filter((arg, i) => arg !== '--root' && args[i - 1] !== '--root') : args;
  const result = specification && !execution
    ? await runSpecification(legacy, sharedArgs)
    : await runExecution(legacy, args, {
        schemas: () => readdir(new URL('./schemas/', import.meta.url)),
        schema: async name => JSON.parse(await readFile(new URL(`./schemas/${name}.schema.json`, import.meta.url), 'utf8')),
      });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (result.valid === false || result.blockers?.length) process.exitCode = 1;
  return result;
}
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => { process.stderr.write(`[browser-testing] ${error.message}\n`); process.exitCode = 1; });
}
