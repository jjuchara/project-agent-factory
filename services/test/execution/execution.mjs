import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { auditInfrastructure, planInfrastructure, applyInfrastructure } from './infra.mjs';
import { importResults, verifyEvidence } from './results.mjs';
import { checkCoverage } from './coverage.mjs';

export const executionRoutes = [
  ['audit-infra', 'test.infrastructure.audit', 'liveChecks'],
  ['plan-infra', 'test.infrastructure.plan', 'changes'],
  ['apply-infra', 'test.infrastructure.apply', 'written'],
  ['import-results', 'test.results.import', 'fingerprint'],
  ['check-coverage', 'test.coverage.check', 'valid'],
  ['schemas', 'test.schemas.list', ''],
].map(([legacy, id, field]) => ({ legacy, id, field, cli: id.split('.') }));

export function matchExecution(argv) {
  for (const route of executionRoutes) {
    if (argv[0] === route.legacy) return { ...route, args: argv.slice(1) };
    if (route.cli.every((word, i) => argv[i] === word)) return { ...route, args: argv.slice(route.cli.length) };
  }
}

export const executionTypes = ['testing-profile', 'bdd-coverage', 'bdd-run'];

export async function runExecution(command, args, { checkPath = (_target) => {}, schemas, schema, workspace = process.cwd() }) {
  const options = { input: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--write') { options.write = true; continue; }
    if (!['--root', '--input', '--registry', '--mapping', '--run', '--plan', '--type'].includes(args[i]) ||
        !args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Invalid argument ${args[i]}`);
    const key = args[i].slice(2);
    if (key === 'input') options.input.push(args[++i]); else options[key] = args[++i];
  }
  const root = path.resolve(options.root ?? workspace ?? process.cwd());
  checkPath(root);
  const json = async (file) => {
    const target = path.resolve(file);
    checkPath(target);
    return JSON.parse(await readFile(target, 'utf8'));
  };
  if (command === 'audit-infra') return auditInfrastructure(root, checkPath);
  if (command === 'plan-infra') return planInfrastructure(root, checkPath);
  if (command === 'apply-infra') {
    if (!options.write || !options.plan) throw new Error('apply-infra requires the reviewed --plan and explicit --write');
    return applyInfrastructure(root, await json(options.plan), checkPath);
  }
  if (command === 'import-results') {
    if (!options.registry || options.input.length !== 1) throw new Error('Provide --registry and one report --input');
    return importResults(root, await json(options.registry), await json(options.input[0]), checkPath);
  }
  if (command === 'check-coverage') {
    if (!options.registry || !options.mapping) throw new Error('Provide --registry and --mapping');
    const registry = await json(options.registry);
    const mapping = await json(options.mapping);
    const run = options.run ? await json(options.run) : null;
    await verifyEvidence(root, mapping, run, checkPath);
    return checkCoverage(registry, mapping, run);
  }
  if (command === 'validate-data') {
    if (!executionTypes.includes(options.type) || options.input.length !== 1) throw new Error('Provide --type and one --input');
    const { default: Ajv } = await import('ajv/dist/2020.js');
    const validate = new Ajv({ strict: false }).compile(await schema(options.type));
    return { valid: validate(await json(options.input[0])), errors: validate.errors };
  }
  if (command === 'schemas') return schemas();
  throw new Error('Unknown testing command');
}
