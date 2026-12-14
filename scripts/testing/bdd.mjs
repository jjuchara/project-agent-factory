export * from '../../services/test/specification/bdd.mjs';

export function checkCoverage(registry, mapping, run = null) {
  const results = registry.scenarios.map((scenario) => {
    const entry = mapping.scenarios?.find((item) => item.id === scenario.id);
    const signature = scenario.variants[0].signature;
    const expected = scenario.variants[0].expectations;
    const covered = expected.filter((item) => entry?.assertions?.some((assertion) => assertion.expectationId === item.id && assertion.file && assertion.symbol));
    const complete = !scenario.conflict && entry?.approvedSignature === signature && expected.length > 0 && covered.length === expected.length;
    // Execution evidence must be bound to the exact approved scenario revision.
    const executions = run?.scenarios?.filter((item) => item.id === scenario.id && item.signature === signature) ?? [];
    const projects = mapping.projects ?? [];
    const fullScope = projects.length > 0 && projects.every((project) => {
      const instances = executions.filter((item) => item.project === project);
      return instances.length === scenario.expectedInstances && new Set(instances.map((item) => item.instance)).size === scenario.expectedInstances;
    });
    const execution = !complete || !executions.length ? 'not-run'
      : !fullScope ? 'blocked'
      : executions.every((item) => item.status === 'passed') ? 'passed'
      : executions.some((item) => item.status === 'failed') ? 'failed' : 'blocked';
    return { id: scenario.id, specification: scenario.conflict ? 'conflict' : entry?.approvedSignature === signature ? 'approved' : 'needs-review', coverage: complete ? 'complete' : 'incomplete', expected: expected.length, covered: covered.length, execution };
  });
  const unresolved = (registry.issues ?? []).map(({ source, line, code }) => ({ source, line, code }));
  return { schemaVersion: 1, unresolved, valid: unresolved.length === 0 && results.length > 0 && results.every((item) => item.coverage === 'complete' && item.execution === 'passed'), scenarios: results, note: 'Assertion mappings and run evidence require review; metadata alone does not prove semantic correctness.' };
}
