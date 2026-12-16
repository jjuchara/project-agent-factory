import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { buildSync } from 'esbuild'

import { openCodeAck } from './helm-native-ack.mjs'
import { nativeTimeouts } from './helm-native-timeouts.mjs'

const limits = nativeTimeouts(process.env.HELM_ACCEPT_EMULATED)
if (process.env.HELM_ACCEPT_EMULATED === '1') console.log('HeLm native smoke: emulated x86-64 timing enabled')
const [codex, opencode, configuredOpenCode] = process.argv.slice(2)
const liveCross = Boolean(configuredOpenCode)
const liveCodex = opencode === '--live-codex' || liveCross
const testOpenCode = opencode !== '--live-codex'
const attachCheck = process.env.HELM_ACCEPT_ATTACH === '1'
const verifyDelivery = process.env.HELM_ACCEPT_DELIVERY === '1'
if (verifyDelivery) assert.ok(liveCross, 'HELM_ACCEPT_DELIVERY requires the live cross-provider command')
const verifyJobs = process.env.HELM_ACCEPT_JOBS === '1'
assert.ok(codex && opencode, 'Supply Codex 0.174.0 and OpenCode V2 2.4.1 executables, or Codex and --live-codex')
const root = realpathSync(mkdtempSync(join(tmpdir(), 'helm-native-')))
const children = []
const sockets = []
const appDir = join(root, 'project')
const other = join(root, 'worktree')
const codexHome = join(root, 'codex')
const state = Object.fromEntries(['DATA', 'CONFIG', 'STATE', 'CACHE'].map(name => ['XDG_' + name + '_HOME', join(root, name)]))
const home = join(root, 'home')
for (const dir of [appDir, codexHome, home, ...Object.values(state)]) mkdirSync(dir)
const env = {
  PATH: process.env.PATH, HOME: home, TMPDIR: root, CODEX_HOME: codexHome, ...state,
  OPENCODE_DISABLE_AUTOUPDATE: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true',
}
const modelRequests = []
const handoffGate = Promise.withResolvers()
const provider = createServer(async (request, response) => {
  const parts = []
  for await (const part of request) parts.push(part)
  const raw = Buffer.concat(parts).toString('utf8')
  const id = 'synthetic-response-' + modelRequests.push(raw)
  if (raw.includes(marker)) await handoffGate.promise
  const modelRequest = JSON.parse(raw)
  const task = modelRequest.input?.flatMap(message => message.content ?? [])
    .map(part => part.text).find(text => text?.startsWith('{"schemaVersion":1,"jobId":'))
  const job = task && JSON.parse(task)
  if (job?.requestId === 'cancel') return
  const answer = job ? JSON.stringify({ jobId: job.jobId, requestId: job.requestId,
    output: job.input.match(/HELM-Q4-[a-f0-9-]+/)?.[0] }) : 'Synthetic fixture acknowledgement'
  const events = [
    { type: 'response.created', response: { id } },
    { type: 'response.output_item.done', item: {
      type: 'message', id: id + '-message', role: 'assistant',
      content: [{ type: 'output_text', text: answer }],
    } },
    { type: 'response.completed', response: { id } },
  ]
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
})
const timers = new Set()
function deadline(ms, message) {
  return new Promise((_, reject) => {
    const timer = setTimeout(() => { timers.delete(timer); reject(new Error(message)) }, ms)
    timers.add(timer)
    timer.unref()
  })
}
function start(binary, args, environment = env) {
  const child = spawn(binary, args, { cwd: appDir, env: environment, stdio: ['pipe', 'pipe', 'pipe'] })
  child.stderr.resume()
  children.push(child)
  return child
}
const marker = 'HELM-' + crypto.randomUUID()
try {
  assert.match(execFileSync(codex, ['--version'], { env, encoding: 'utf8' }), /\b0\.174\.0\b/)
  if (testOpenCode) assert.match(execFileSync(opencode, ['--version'], { env, encoding: 'utf8' }), /v2\.4\.1\b/)
  const git = (...args) => execFileSync('git', ['-C', appDir, ...args], { env, stdio: 'pipe' })
  git('init')
  git('-c', 'user.name=Smoke', '-c', 'user.email=smoke@example.invalid', 'commit', '--allow-empty', '-m', 'smoke')
  git('worktree', 'add', '--detach', other)

  const entry = join(root, 'entry.ts')
  writeFileSync(entry, ['adapters/managed-context.ts', 'services/context/package.ts', 'services/agents/discovery.ts',
    'services/context/delivery.ts', 'services/execution/jobs.ts', 'adapters/codex-job.ts', 'adapters/opencode-job.ts']
    .map(file => `export * from ${JSON.stringify(join(process.cwd(), file))}`).join('\n'))
  const bundle = join(root, 'entry.cjs')
  buildSync({ entryPoints: [entry], outfile: bundle, bundle: true, format: 'cjs', platform: 'node' })
  const { codexContextRoute, openCodeContextRoute, managedContextAdapter, exportContext, deliverContext, deliveryJournal, discover,
    codexJobRoute, openCodeJobRoute, jobManager } =
    createRequire(import.meta.url)(bundle)

  const config = ['-c', 'mcp_servers={}', '-c', 'features.hooks=false', '-c', 'analytics.enabled=false']
  if (!liveCodex) {
    await new Promise((resolve, reject) => {
      provider.once('error', reject)
      provider.listen(0, '127.0.0.1', resolve)
    })
    config.push('-c', 'model_provider="probe"', '-c', 'model_providers.probe.name="Local probe"',
      '-c', `model_providers.probe.base_url="http://127.0.0.1:${provider.address().port}"`,
      '-c', 'model_providers.probe.wire_api="responses"')
  }
  const selectedEnv = liveCodex ? { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: root,
    ...(process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}) } : env
  const spin = async (check, name, attempts = liveCodex ? 900 : 100) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const result = check()
      if (result) return result
      await delay(50)
    }
    throw new Error(name + ' did not complete')
  }
  async function codexConnection(send, listen) {
    const requests = new Map()
    const events = []
    listen(line => {
      let msg
      try { msg = JSON.parse(line) } catch { return }
      if (msg.method) events.push(msg)
      const pending = requests.get(msg.id)
      if (pending && !msg.method) {
        requests.delete(msg.id)
        if (msg.error) pending.reject(new Error('Native RPC refused: ' + msg.error.code))
        else pending.resolve(msg.result)
      }
    })
    let requestId = 0
    const rpc = (method, params) => {
      const id = ++requestId
      const reply = new Promise((resolve, reject) => requests.set(id, { resolve, reject }))
      send(JSON.stringify({ method, params, id }))
      return Promise.race([reply, deadline(limits.rpcMs(method), 'Codex RPC timed out: ' + method)]).finally(() => requests.delete(id))
    }
    await rpc('initialize', { clientInfo: { name: 'helm-test', version: '1.0' } })
    send('{"method":"initialized"}')
    return { rpc, events }
  }
  let openConnection
  if (attachCheck) {
    const reserve = createServer()
    await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve))
    const address = 'ws://127.0.0.1:' + reserve.address().port
    await new Promise(resolve => reserve.close(resolve))
    const server = start(codex, ['app-server', ...config, '--listen', address], selectedEnv)
    server.stdout.resume()
    openConnection = async () => {
      for (let attempt = 0; attempt < limits.codexConnectAttempts; attempt++) {
        const socket = new WebSocket(address)
        const opened = await new Promise(resolve => {
          socket.addEventListener('open', () => resolve(true), { once: true })
          socket.addEventListener('error', () => resolve(false), { once: true })
        })
        if (opened) {
          sockets.push(socket)
          return codexConnection(text => socket.send(text), onData =>
            socket.addEventListener('message', event => onData(event.data)))
        }
        await delay(100)
      }
      throw new Error('Could not establish the managed Codex loopback connection')
    }
  } else {
    openConnection = () => {
      const child = start(codex, ['app-server', ...config], selectedEnv)
      const lines = createInterface({ input: child.stdout })
      return codexConnection(text => child.stdin.write(text + '\n'), onData => lines.on('line', onData))
    }
  }
  const { rpc, events } = await openConnection()
  const projectId = 'synthetic'
  const scopes = [{ projectId, workspaceId: 'main' }, { projectId, workspaceId: 'detached' }]
  const workspaces = [{ root: appDir, scope: scopes[0] }, { root: other, scope: scopes[1] }]
  async function probeJobs(provider, route) {
    const scope = scopes[0]
    const authority = { scope, allowedEffects: ['read', 'spawn', 'delivery'], capabilities: ['jobs.manage', 'jobs.profile:probe'] }
    const directory = join(root, provider + '-jobs')
    mkdirSync(directory)
    const manager = jobManager({ directory, limit: 1,
      profiles: new Map([['probe', { route, input: { type: 'string' }, output: { type: 'string' } }]]),
      resolveWorkspace: scope => workspaces.find(row => row.scope.workspaceId === scope.workspaceId),
    })
    const submit = (name, input) => manager.submit({ requestId: name, profile: 'probe', deadline: Date.now() + 45_000, input }, authority)
    const marker = 'HELM-Q4-' + crypto.randomUUID()
    const success = submit('fresh-result', 'Return this exact string as output: ' + marker + '. Use no tools.')
    const cancelled = submit('cancel', 'Return the numbers 1 to 1000. Use no tools.')
    assert.equal(cancelled.status, 'queued')
    assert.equal(manager.status(success.jobId, { ...authority, scope: scopes[1] }).error, 'job-unavailable')
    const result = await spin(() => {
      const receipt = manager.status(success.jobId, authority)
      return receipt.status !== 'running' && receipt
    }, provider + ' job result')
    assert.equal(result.status, 'succeeded', JSON.stringify(result))
    assert.equal(result.output, marker)
    return { manager, authority, cancelled }
  }
  if (verifyJobs) {
    let secondTurn
    const route = codexJobRoute({ rpc: async (method, input) => {
      const result = await rpc(method, input)
      if (method === 'turn/start' && input.input[0].text.includes('"requestId":"cancel"')) secondTurn = result.turn.id
      return result
    }, completed: async (threadId, turnId, signal) => {
      while (!signal.aborted) {
        const matches = event => event.params?.threadId === threadId &&
          (event.params?.turnId === turnId || event.params?.turn?.id === turnId)
        const done = events.find(event => event.method === 'turn/completed' && matches(event))
        if (done) {
          const items = events.filter(event => event.method === 'item/completed' && matches(event))
          const messages = items.filter(event => event.params.item.type === 'agentMessage')
          assert.ok(items.every(event => !['commandExecution', 'mcpToolCall'].includes(event.params.item.type)))
          return { status: done.params.turn.status, text: messages.at(-1)?.params.item.text }
        }
        await delay(25, undefined, { signal })
      }
    } }, liveCodex ? 'gpt-6.2-sol' : 'gpt-5.2')
    const { manager, authority, cancelled } = await probeJobs('Codex', route)
    await spin(() => secondTurn, 'Codex active turn')
    manager.cancel(cancelled.jobId, authority)
    await spin(() => manager.status(cancelled.jobId, authority).status === 'cancelled', 'Codex confirmed cancellation')
    assert.ok(events.some(event => event.method === 'turn/completed' && event.params.turn.id === secondTurn &&
      event.params.turn.status === 'interrupted'))
    if (!liveCodex) {
      const requests = modelRequests.filter(raw => raw.includes('fresh-result')).map(raw => JSON.parse(raw))
      assert.ok(requests.length, 'Expected request to the synthetic model endpoint')
      const offered = requests.flatMap(request => request.tools?.map(tool => tool.name ?? tool.type) ?? [])
      assert.ok(!offered.some(name => /shell|exec_command|apply_patch|spawn_agent|web_search|^mcp__/.test(name)),
        'Unexpected enabled Codex tool: ' + JSON.stringify(offered))
      console.log('Codex 0.174.0 offered no shell, edit, delegation, web or MCP tool to the isolated test model')
    }
    console.log('Codex Q4: fresh scoped job, correlated model output, interrupted native turn, queued slot and worktree rejection')
  }
  const codexRows = []
  const plan = 'Synthetic plan: retain case 1 and wait for the handoff.'
  for (const [index, directory] of [appDir, appDir, other].entries()) {
    const { thread } = await rpc('thread/start', {
      cwd: directory, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: false, model: liveCodex ? 'gpt-6.2-sol' : 'gpt-5.2',
    })
    assert.deepEqual(thread.turns, [], 'A new thread starts with empty history')
    const { turn } = await rpc('turn/start', {
      threadId: thread.id, input: [{
        type: 'text', text: (index === 1 ? plan + ' ' : '') + 'Reply exactly WARMUP-' + index + ' without using tools.',
        text_elements: [],
      }],
    })
    await spin(() => events.some(event => event.method === 'turn/completed' &&
      event.params.threadId === thread.id && event.params.turn.id === turn.id), 'Codex warmup', limits.setupAttempts)
    codexRows.push({
      root: directory, endpointId: 'codex-' + index, version: '0.174.0', expiresAt: Date.now() + 120_000,
      effects: ['delivery'], capabilities: ['context.receive'],
      identity: { ...scopes[index === 2 ? 1 : 0], provider: 'codex', instanceId: 'fixture', sessionId: thread.id, activationId: 'active' },
    })
  }

  const codexAdapter = managedContextAdapter(() => codexRows, codexContextRoute(rpc, () => undefined))
  async function inspectFixture(row) {
    const { thread } = await rpc('thread/read', { threadId: row.identity.sessionId, includeTurns: false })
    return { status: thread.status?.type, cwdMatches: realpathSync(thread.cwd) === row.root }
  }
  const selectedThread = codexRows[1].identity.sessionId
  const initial = await rpc('thread/read', { threadId: selectedThread, includeTurns: true })
  assert.ok(JSON.stringify(initial.thread.turns).includes(plan))
  const list = await Promise.all(codexRows.map(row => codexAdapter.resolve(row, new AbortController().signal)))
  assert.equal(await codexAdapter.resolve({ ...codexRows[1],
    identity: { ...codexRows[1].identity, instanceId: 'unregistered-instance' },
  }, new AbortController().signal), undefined)
  const afterDiscovery = await rpc('thread/read', { threadId: selectedThread, includeTurns: true })
  assert.deepEqual(afterDiscovery.thread.turns, initial.thread.turns, 'Discovery preserves existing dialogue and plan')
  if (attachCheck) {
    const secondConnection = await openConnection()
    const attached = managedContextAdapter(() => codexRows, codexContextRoute(secondConnection.rpc, () => undefined))
    const selected = await attached.resolve(codexRows[1], new AbortController().signal)
    assert.equal(selected?.identity.sessionId, selectedThread)
    const retained = await secondConnection.rpc('thread/read', { threadId: selectedThread, includeTurns: true })
    assert.deepEqual(retained.thread.turns, initial.thread.turns)
    console.log('Codex 0.174.0 second native client attached to the already open managed thread and retained its plan')
  }
  assert.deepEqual(discover({ path: '', workspaces, history: [], processes: [], endpoints: list.filter(Boolean), now: Date.now() })
    .addressable.map(row => row.endpointId), ['codex-0', 'codex-1', 'codex-2'],
    JSON.stringify(await Promise.all(codexRows.map(inspectFixture))))
  const journalDirectory = join(root, 'receipts')
  mkdirSync(journalDirectory)
  const journal = deliveryJournal(journalDirectory)
  async function handoff(adapter, target, deliveryId, sourceId = 'fixture', now = Date.now(), timeoutMs = 8000) {
    const targetScope = { projectId, workspaceId: target.identity.workspaceId }
    const { package: packet } = exportContext({
      revision: 1, createdAt: now, expiresAt: now + 60_000, source: scopes[0], target: targetScope,
      provenance: { author: 'Synthetic fixture', sourceId },
      goal: 'Include exactly this acknowledgment marker in the reply: ' + deliveryId + '. Use no tools.', evidence: [],
    }, scopes[0], targetScope, now, () => undefined)
    // The package carries only scope fields, while the live selection carries the whole native identity.
    assert.ok(packet, 'Valid fixture package required')
    return deliverContext({
      deliveryId, packet, source: scopes[0], target,
      targetAuthority: { scope: target.identity, allowedEffects: ['delivery'], capabilities: ['context.receive'] },
      workspaces, fingerprint: () => undefined, adapter, journal, timeoutMs,
    })
  }
  function checkBusy(target, receipt) {
    assert.equal(receipt.status, 'rejected', JSON.stringify(receipt))
    assert.equal(receipt.reason, 'busy', JSON.stringify(receipt))
    console.log(target.identity.provider + ' refused a second delivery while busy')
  }
  const codexReceipt = await handoff(codexAdapter, codexRows[1], marker)
  assert.equal(codexReceipt.status, 'delivered')
  assert.equal(typeof codexReceipt.nativeReceiptId, 'string')
  if (verifyDelivery || !liveCodex) {
    const completed = () => events.some(event => event.method === 'turn/completed' &&
      event.params.threadId === selectedThread && event.params.turn.id === codexReceipt.nativeReceiptId)
    const route = codexContextRoute(rpc, () => undefined)
    let missedWindow = false
    const probe = managedContextAdapter(() => codexRows, {
      async inspect(id, signal) {
        const state = await route.inspect(id, signal)
        missedWindow ||= completed()
        console.log('Codex repeat inspection', state?.state, 'first turn completed:', missedWindow)
        return state
      },
      // Never launch an unintended second turn if the first one has finished.
      async post() {
        missedWindow = true
        throw new Error('Codex busy window missed')
      },
    })
    try {
      if (!liveCodex) await spin(() => modelRequests.some(value => value.includes(marker)), 'Held Codex request')
      const repeat = await handoff(probe, codexRows[1], marker + '-busy')
      assert.ok(!missedWindow, 'Codex busy window missed before refusal')
      checkBusy(codexRows[1], repeat)
    } finally {
      handoffGate.resolve()
    }
    await spin(completed, 'First Codex turn completion')
    console.log('Codex first turn completion confirmed')
  }
  let acknowledged
  if (liveCodex) {
    const targetId = codexRows[1].identity.sessionId
    const related = event => event.params.threadId === targetId &&
      (event.params.turnId ?? event.params.turn?.id) === codexReceipt.nativeReceiptId
    const completed = await spin(() => events.find(event => event.method === 'turn/completed' &&
      related(event)), 'Live Codex turn completion')
    assert.equal(completed.params.turn.status, 'completed', 'Live Codex turn failed')
    acknowledged = events.find(event => event.method === 'item/completed' && related(event) &&
      event.params.item?.type === 'agentMessage' && event.params.item.text?.includes(marker))
    assert.ok(acknowledged, 'The correlated assistant output must contain the exact receipt marker')
    assert.ok(!events.some(event => event.method === 'item/completed' && event.params.threadId !== targetId &&
      event.params.item?.type === 'agentMessage' && event.params.item.text?.includes(marker)))
  } else {
    await spin(() => modelRequests.some(value => value.includes(marker)), 'Local synthetic Codex request')
  }
  for (const [index, row] of codexRows.entries()) {
    const history = await rpc('thread/read', { threadId: row.identity.sessionId, includeTurns: true })
    assert.equal(JSON.stringify(history).includes(marker), index === 1)
    if (index === 1) assert.deepEqual(history.thread.turns.slice(0, initial.thread.turns.length), initial.thread.turns)
  }
  console.log(liveCodex ? 'Codex 0.174.0 live model acknowledged the marker only in the selected thread'
    : 'Codex 0.174.0 native transport: marker only in selected thread; local stub is not a model')

  if (testOpenCode) {
    const openChild = start(opencode, ['serve', '--hostname', '127.0.0.1', '--port', '0'])
    let startup = ''
    openChild.stdout.on('data', data => { startup = (startup + data).slice(-8192) })
    const [base, password] = await Promise.race([spin(() => {
      const base = startup.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      const password = startup.match(/server password (\S+)/)?.[1]
      return base && password && [base, password]
    }, 'OpenCode startup', limits.setupAttempts), deadline(limits.startupMs, 'OpenCode startup timed out')])
    const authorization = 'Basic ' + Buffer.from('opencode:' + password).toString('base64')
    if (liveCross) {
      let credential
      try {
        credential = execFileSync(configuredOpenCode, ['auth', 'export', 'deepseek'], {
          env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000,
        })
        execFileSync(opencode, ['auth', 'import', '--server', base], {
          env: { ...env, OPENCODE_PASSWORD: password }, input: credential,
          stdio: ['pipe', 'ignore', 'ignore'], timeout: 15_000,
        })
      } catch {
        throw new Error('Pinned OpenCode could not import the selected DeepSeek integration')
      } finally {
        credential?.fill(0)
      }
    }
    const native = async (path, method = 'GET', body) => {
      const response = await fetch(new URL('/api/' + path, base), {
        method, headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(limits.requestMs(path, method)),
      })
      if (response.status === 204) return
      assert.ok(response.ok, path + ': ' + response.status)
      const data = await response.json()
      return data.session ?? data.data ?? data
    }
    if (verifyJobs) {
      const rules = [{ action: '*', resource: '*', effect: 'deny' },
        { action: 'read', resource: '*', effect: 'allow' }]
      const readOnly = await native('session', 'POST', { title: 'HeLm permission probe',
        location: { directory: appDir }, permissions: rules })
      const target = 'session/' + readOnly.id
      for (const action of ['read', 'edit', 'shell', 'external_directory', 'subagent']) {
        const reply = await native(target + '/permission', 'POST', {
          action, resources: ['sample.txt'], save: ['sample.txt'],
        })
        assert.equal(reply.effect, action === 'read' ? 'allow' : 'deny', JSON.stringify(reply))
      }
      const child = await native('session', 'POST', { title: 'HeLm child identity probe', parentID: readOnly.id,
        location: { directory: appDir }, permissions: rules })
      assert.equal((await native('session/' + child.id)).parentID, readOnly.id)
      assert.equal((await native('session/' + child.id)).location.directory, appDir)
      await native(target, 'DELETE')
      const writer = await native('session', 'POST', { title: 'HeLm scoped edit probe',
        location: { directory: appDir }, permissions: [...rules, { action: 'edit', resource: 'approved.txt', effect: 'allow' }] })
      for (const resource of ['approved.txt', 'other.txt']) {
        const reply = await native('session/' + writer.id + '/permission', 'POST', {
          action: 'edit', resources: [resource], save: [resource],
        })
        assert.equal(reply.effect, resource === 'approved.txt' ? 'allow' : 'deny', JSON.stringify(reply))
      }
      await native('session/' + writer.id, 'DELETE')
      console.log('OpenCode native permissions: read only, child identity and single-resource edit policy passed')
    }
    if (verifyJobs && liveCross) {
      let cancelSession
      let interrupted = false
      const route = openCodeJobRoute(async (path, method, body) => {
        const result = await native(path, method, body)
        if (path.endsWith('/prompt') && body.text.includes('"requestId":"cancel"')) cancelSession = path.split('/')[1]
        if (path.includes('/interrupt?')) interrupted = result.interrupted === true
        return result
      }, { providerID: 'deepseek', id: 'deepseek-v4-pro' })
      const { manager, authority, cancelled } = await probeJobs('OpenCode', route)
      await spin(() => cancelSession, 'OpenCode active prompt')
      manager.cancel(cancelled.jobId, authority)
      await spin(() => manager.status(cancelled.jobId, authority).status === 'cancelled', 'OpenCode confirmed cancellation')
      assert.ok(interrupted, 'OpenCode must acknowledge native interruption')
      assert.ok(!Object.hasOwn(await native('session/active'), cancelSession))
      console.log('OpenCode Q4: fresh scoped job, correlated model output, interrupted native session, queued slot and worktree rejection')
    }
    const openRows = []
    for (const [index, directory] of [appDir, appDir, other].entries()) {
      const item = await native('session', 'POST', {
        title: 'HeLm synthetic ' + index, location: { directory },
        permissions: [{ action: '*', resource: '*', effect: 'deny' }],
        ...(liveCross ? { model: { providerID: 'deepseek', id: 'deepseek-v4-pro' } } : {}),
      })
      openRows.push({
        root: directory, endpointId: 'opencode-' + index, version: '2.4.1', expiresAt: Date.now() + 60_000,
        effects: ['delivery'], capabilities: ['context.receive'],
        identity: { ...scopes[index === 2 ? 1 : 0], provider: 'opencode', instanceId: 'fixture', sessionId: item.id, activationId: 'active' },
      })
    }
    const openAdapter = managedContextAdapter(() => openRows, openCodeContextRoute(base, authorization))
    const openRoot = 'experimental/session/' + openRows[2].identity.sessionId
    if (attachCheck) assert.deepEqual((await native(openRoot + '/export')).messages, [])
    const openEndpoints = await Promise.all(openRows.map(row => openAdapter.resolve(row, new AbortController().signal)))
    assert.deepEqual(openEndpoints.map(row => row?.endpointId), openRows.map(row => row.endpointId))
    const openDeliveryId = liveCross ? marker + '-OC' : 'opencode-local'
    const openReceipt = await handoff(openAdapter, openRows[2], openDeliveryId, codexReceipt.nativeReceiptId)
    assert.equal(openReceipt.status, 'queued', JSON.stringify(openReceipt))
    if (attachCheck && !liveCross) {
      const before = await native('session/' + openRows[2].identity.sessionId + '/inbox')
      assert.ok(JSON.stringify(before).includes(openDeliveryId))
      const reconnected = managedContextAdapter(() => openRows, openCodeContextRoute(base, authorization))
      assert.equal((await reconnected.resolve(openRows[2], new AbortController().signal))?.endpointId, openRows[2].endpointId)
      const after = await native('session/' + openRows[2].identity.sessionId + '/inbox')
      assert.deepEqual(after, before)
      console.log('OpenCode 2.4.1 reconnected to the existing managed session and retained its pending context')
    }
    if (liveCross) {
      const selectedId = openRows[2].identity.sessionId
      for (const row of openRows) {
        const inbox = await native('session/' + row.identity.sessionId + '/inbox')
        assert.equal(JSON.stringify(inbox).includes(openDeliveryId), row.identity.sessionId === selectedId,
          'OpenCode marker must be queued only in the selected inbox')
      }
      const started = Date.now()
      await native('session/' + selectedId + '/prompt', 'POST', {
        text: 'State the exact deliveryId in the queued HeLm context. Reply without using tools.',
        resume: true, delivery: 'queue',
      })
      if (verifyDelivery) checkBusy(openRows[2], await handoff(openAdapter, openRows[2], marker + '-oc-busy'))
      let outcome
      for (let attempt = 1; attempt <= 60; attempt++) {
        const running = attempt === 60 && Object.hasOwn(await native('session/active'), selectedId)
        const history = await native(openRoot + '/export')
        outcome = openCodeAck(history.messages, openDeliveryId, running)
        if (outcome === 'acknowledged' || outcome === 'model-error' || attempt === 60) break
        await delay(1000)
      }
      console.log('OpenCode marker:', outcome, 'elapsed ms:', Date.now() - started)
      assert.equal(outcome, 'acknowledged', 'OpenCode assistant marker: ' + outcome)
      for (const [index, row] of openRows.entries()) {
        const history = await native('experimental/session/' + row.identity.sessionId + '/export')
        assert.equal(JSON.stringify(history).includes(openDeliveryId), index === 2)
      }
      console.log('OpenCode 2.4.1 live DeepSeek model acknowledged the queued Codex context')
    }
    if (verifyDelivery) {
      // Drop only the response to a real inbox write. A retry must never post twice.
      const target = openRows[0]
      const id = marker + '-lost-ack'
      let attempts = 0
      let queued = false
      const loseAck = {
        resolve: openAdapter.resolve,
        async send(...args) {
          attempts++
          const reply = await openAdapter.send(...args)
          queued = reply.status === 'queued'
          return new Promise(() => {})
        },
      }
      const initialTime = Date.now()
      const deliver = () => handoff(loseAck, target, id, 'fixture', initialTime, 1500)
      const unknown = await deliver()
      assert.ok(queued)
      assert.equal(unknown.status, 'unknown')
      assert.equal((await deliver()).status, 'unknown')
      assert.equal(attempts, 1)
      const inbox = await native('session/' + target.identity.sessionId + '/inbox')
      assert.ok(JSON.stringify(inbox).includes(id))
      console.log('OpenCode inbox confirmed delivery after lost acknowledgement; retry did not resend')
    }
    await native('session/' + openRows[2].identity.sessionId, 'DELETE')
    assert.equal(await openAdapter.resolve(openRows[2], new AbortController().signal), undefined)
    if (verifyDelivery) {
      const stale = await handoff(openAdapter, openRows[2], marker + '-closed')
      assert.equal(stale.status, 'rejected', JSON.stringify(stale))
      console.log('OpenCode deleted session rejected: ' + stale.reason)
    }
    if (!liveCross) console.log('OpenCode 2.4.1 native transport: exact native cwd verified and queue acknowledged without model wake-up')
  }
} finally {
  handoffGate.resolve()
  for (const timer of timers) clearTimeout(timer)
  for (const socket of sockets) socket.close()
  const closed = children.map(child => new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve()
    child.once('close', resolve)
    child.kill()
    const timer = setTimeout(() => child.kill('SIGKILL'), 1000)
    timer.unref()
  }))
  provider.closeAllConnections()
  provider.close()
  await Promise.all(closed)
  rmSync(root, { recursive: true, force: true })

}
