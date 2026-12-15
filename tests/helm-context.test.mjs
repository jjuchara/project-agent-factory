import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { after, test } from 'node:test'
import { buildSync } from 'esbuild'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'helm-context-test-')))
after(() => rmSync(root, { recursive: true, force: true }))
const files = [
  'services/context/package.ts', 'services/context/files.ts', 'services/context/delivery.ts',
  'services/agents/discovery.ts', 'adapters/managed-context.ts',
]
const entry = join(root, 'fixture.ts')
const bundle = join(root, 'fixture.cjs')
writeFileSync(entry, files.map(path => `export * from ${JSON.stringify(join(process.cwd(), path))}`).join('\n'))
buildSync({ entryPoints: [entry], outfile: bundle, bundle: true, format: 'cjs', platform: 'node' })
const { exportContext, validateContext, workspaceFingerprint, discover, currentEndpoint,
  deliveryJournal, deliverContext, managedContextAdapter, codexContextRoute } = createRequire(import.meta.url)(bundle)

const source = { projectId: 'project', workspaceId: 'source' }
const target = { projectId: 'project', workspaceId: 'target' }
const now = Date.now()
const sha256 = createHash('sha256').update('sample').digest('hex')
const draft = {
  revision: 1, createdAt: now - 10, expiresAt: now + 60_000, source, target,
  provenance: { author: 'Fixture', sourceId: 'request-1' },
  goal: 'Synthetic handoff',
  evidence: [{ kind: 'workspace-file', ref: 'evidence.txt', sha256 }],
}
const workspace = join(root, 'workspace')
const second = join(root, 'other-worktree')
mkdirSync(workspace)
mkdirSync(second)
writeFileSync(join(workspace, 'evidence.txt'), 'sample')
const fingerprint = ref => workspaceFingerprint(workspace, ref)
const workspaces = [{ root: workspace, scope: source }, { root: second, scope: target }]
const endpoint = (sessionId, scope = target) => ({
  endpointId: 'endpoint-' + sessionId, state: 'idle',
  version: 'fixture', cwd: scope === target ? second : workspace, expiresAt: now + 60_000,
  identity: { ...scope, provider: 'codex', instanceId: 'instance', sessionId, activationId: 'current' },
  effects: ['delivery'], capabilities: ['context.receive'],
})
const authority = { scope: target, allowedEffects: ['delivery'], capabilities: ['context.receive'] }

test('context export is deterministic, detached, revisioned and scope constrained', () => {
  const exported = exportContext(draft, source, target, now, fingerprint)
  assert.equal(exported.valid, true)
  assert.notEqual(exported.package.draft, draft)
  const reordered = Object.fromEntries(Object.entries(draft).reverse())
  assert.equal(exportContext(reordered, source, target, now, fingerprint).package.id, exported.package.id)
  const revised = { ...draft, revision: 2, parent: exported.package.id, goal: 'Revised handoff' }
  assert.notEqual(exportContext(revised, source, target, now, fingerprint, exported.package).package.id, exported.package.id)
  assert.equal(exportContext(revised, source, target, now, fingerprint).issue, 'revision')
  assert.equal(exportContext({ ...revised, revision: 3 }, source, target, now, fingerprint, exported.package).issue, 'revision')
  assert.equal(validateContext({ ...exported.package, draft: { ...draft, goal: 'Edited' } }, source, target, now).issue, 'fingerprint')
  assert.equal(validateContext(exported.package, target, source, now).issue, 'scope')
  assert.equal(validateContext(exported.package, source, target, now, () => 'different').issue, 'drift')
  assert.equal(validateContext(exported.package, source, target, draft.expiresAt).issue, 'expired')
  assert.equal(exportContext({ ...draft, evidence: [{ kind: 'workspace-file', ref: '../outside', sha256 }] },
    source, target, now, fingerprint).issue, 'reference')
  assert.equal(exportContext({ ...draft, evidence: [{ kind: 'reference', ref: 'https://user:pass@example.invalid' }] },
    source, target, now, fingerprint).issue, 'reference')
  assert.equal(exportContext({ ...draft, goal: '-----BEGIN PRIVATE KEY-----' },
    source, target, now, fingerprint).issue, 'secret')
  assert.equal(exportContext({ ...draft, remaining: Array(32).fill('n'.repeat(6000)) },
    source, target, now, fingerprint).issue, 'size')
})

test('discovery distinguishes same-worktree sessions, reused IDs and history-only metadata', () => {
  const first = endpoint('one', source)
  const sibling = endpoint('sibling', source)
  const third = endpoint('third')
  const options = {
    path: '', workspaces, endpoints: [first, sibling, third], now,
    history: [{ provider: 'codex', sessionId: 'past', cwd: workspace, hidden: 'payload' }],
    processes: [{ provider: 'codex', pid: 13, cwd: workspace }, { provider: 'claude', pid: 99, cwd: root }],
  }
  const result = discover(options)
  assert.deepEqual(result.addressable.map(row => row.identity.sessionId), ['one', 'sibling', 'third'])
  assert.deepEqual(result.history.map(row => row.sessionId), ['past'])
  assert.equal(result.history[0].hidden, undefined)
  assert.deepEqual(result.processes.map(row => row.pid), [13])
  assert.equal(currentEndpoint(first, { ...first, identity: { ...first.identity, activationId: 'reused' } }, workspaces, now), undefined)
  assert.equal(currentEndpoint(third, { ...third, cwd: workspace }, workspaces, now), undefined)
  assert.equal(discover({ ...options, endpoints: [first, first, { ...third, state: 'exited' }] }).nextAction,
    'open-session-in-workspace')
})

test('delivery validates freshness and turn, distinguishes acceptance and persists unknown without replay', async () => {
  const targetSession = endpoint('third')
  const packet = exportContext(draft, source, target, now, fingerprint).package
  const storage = join(root, 'receipts')
  mkdirSync(storage)
  let calls = 0
  const adapter = {
    resolve: async () => targetSession,
    send: async (_endpoint, deliveryId) => { calls++; return { deliveryId, status: 'delivered' } },
  }
  const options = {
    packet, source, target: targetSession, targetAuthority: authority,
    workspaces, fingerprint, adapter, journal: deliveryJournal(storage), timeoutMs: 2000,
  }
  const send = (deliveryId, changes = {}) => deliverContext({ ...options, ...changes, deliveryId })
  assert.equal((await send('fresh')).status, 'delivered')
  assert.equal((await send('fresh')).status, 'delivered')
  assert.equal(calls, 1)
  assert.equal((await send('fresh', { expectedTurnId: 'other' })).reason, 'delivery-id-conflict')
  assert.equal((await send('wrong', { adapter: { ...adapter, resolve: async () => ({ ...targetSession, cwd: workspace }) } })).status,
    'rejected')
  assert.equal((await send('stale', { adapter: { ...adapter, resolve: async () => ({ ...targetSession, expiresAt: now - 1 }) } })).status,
    'rejected')
  const busy = { ...targetSession, state: 'busy', activeTurnId: 'turn', capabilities: ['context.receive', 'context.steer'] }
  const busyAdapter = { ...adapter, resolve: async () => busy }
  assert.equal((await send('busy', { adapter: busyAdapter })).reason, 'busy')
  const steerAuthority = { ...authority, capabilities: ['context.receive', 'context.steer'] }
  assert.equal((await send('steer', { adapter: busyAdapter, targetAuthority: steerAuthority, expectedTurnId: 'turn' })).status,
    'delivered')
  assert.equal((await send('refused', { adapter: { ...adapter, send: async (_target, deliveryId) => ({ deliveryId, status: 'rejected' }) } })).status,
    'rejected')
  assert.equal((await send('accepted', { adapter: { ...adapter, send: async (_target, deliveryId) => ({ deliveryId, status: 'accepted' }) } })).status,
    'accepted')
  const timeout = { ...adapter, send: () => { calls++; return new Promise(() => {}) } }
  assert.equal((await send('timed', { adapter: timeout, timeoutMs: 15 })).status, 'unknown')
  assert.equal((await send('timed', { journal: deliveryJournal(storage) })).status, 'unknown')
  assert.equal(calls, 3)
})

test('managed Codex route reinspects native cwd and never reports model acceptance on start ack', async () => {
  const row = { ...endpoint('exact'), root: second }
  const rpcCalls = []
  const route = codexContextRoute(async (method, params) => {
    rpcCalls.push([method, params.threadId])
    return method === 'thread/read' ? { thread: { id: 'exact', cwd: second, status: { type: 'idle' } } }
      : { turn: { id: 'native-turn' } }
  }, () => undefined)
  let registrations = [row]
  const adapter = managedContextAdapter(() => registrations, route)
  const signal = new AbortController().signal
  const found = await adapter.resolve(row, signal)
  const packet = exportContext(draft, source, target, now, fingerprint).package
  assert.deepEqual(await adapter.send(found, 'delivery', packet, signal), {
    deliveryId: 'delivery', status: 'delivered', nativeReceiptId: 'native-turn',
  })
  assert.deepEqual(rpcCalls, [['thread/read', 'exact'], ['thread/read', 'exact'], ['turn/start', 'exact']])
  registrations = [{ ...row, identity: { ...row.identity, activationId: 'different' } }]
  assert.equal((await adapter.send(found, 'stale', packet, signal)).status, 'rejected')
})

test('Codex reinspection distinguishes activation from completion and journals refusal without posting', async () => {
  const row = { ...endpoint('race'), root: second, capabilities: ['context.receive', 'context.steer'] }
  const storage = join(root, 'race')
  mkdirSync(storage)
  for (const [states, reason] of [[['active'], 'busy'], [['idle', 'active'], 'busy'], [['active', 'idle'], 'stale-turn']]) {
    const calls = []
    const route = codexContextRoute(async method => {
      calls.push(method)
      return { thread: { id: 'race', cwd: second, status: { type: states[calls.length - 1] } } }
    }, () => 'first')
    const deliveryId = states.join('-')
    const options = {
      deliveryId, packet: exportContext(draft, source, target, now, fingerprint).package,
      source, target: row, targetAuthority: { ...authority, capabilities: row.capabilities },
      workspaces, fingerprint, adapter: managedContextAdapter(() => [row], route),
      journal: deliveryJournal(storage), timeoutMs: 2000,
      expectedTurnId: reason === 'stale-turn' ? 'first' : undefined,
    }
    assert.deepEqual(await deliverContext(options), { deliveryId, status: 'rejected', reason })
    assert.equal((await deliverContext(options)).reason, reason)
    assert.deepEqual(calls, states.map(() => 'thread/read'))
  }
})
