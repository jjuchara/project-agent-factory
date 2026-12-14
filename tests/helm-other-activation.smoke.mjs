import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

export async function discoverOpenCode(binary, state, cwd, expectedPlugin) {
  const env = {
    PATH: process.env.PATH, HOME: state, USERPROFILE: state, OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_DISABLE_MODELS_FETCH: 'true',
    ...Object.fromEntries(['DATA', 'CONFIG', 'STATE', 'CACHE'].map(name => ['XDG_' + name + '_HOME', join(state, name)])),
  }
  assert.match(execFileSync(binary, ['--version'], { cwd, env, encoding: 'utf8' }), /\bv?2\.4\.1\b/)
  const server = spawn(binary, ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd, env, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  let launchError
  server.on('error', error => { launchError = error })
  server.stdout.on('data', chunk => { logs += chunk })
  server.stderr.on('data', chunk => { logs += chunk })
  const safeLogs = () => logs.replace(/server password \S+/g, 'server password [redacted]')
  try {
    let url
    let password
    for (let attempt = 0; attempt < 100; attempt++) {
      if (launchError) throw launchError
      url = logs.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      password = logs.match(/server password (\S+)/)?.[1]
      if ((url && password) || server.exitCode !== null) break
      await delay(50)
    }
    assert.ok(url && password, safeLogs())
    const list = async kind => {
      const endpoint = new URL('/api/' + kind, url)
      endpoint.searchParams.set('location[directory]', realpathSync(cwd))
      const response = await fetch(endpoint, { signal: AbortSignal.timeout(3000),
        headers: { Authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64') } })
      assert.equal(response.status, 200, safeLogs())
      return (await response.json()).data
    }
    let plugins
    for (let attempt = 0; attempt < 100; attempt++) {
      plugins = await list('plugin')
      if (!expectedPlugin || plugins.some(plugin => plugin.id === expectedPlugin && plugin.state.status === 'active')) break
      await delay(50)
    }
    let commands
    let skills
    for (let attempt = 0; attempt < 100; attempt++) {
      const catalogs = await Promise.all([list('command'), list('skill')])
      commands = catalogs[0]
      skills = catalogs[1]
      if (!expectedPlugin || (commands.some(command => command.name.endsWith('-status')) &&
          skills.some(skill => skill.name.endsWith('-status')))) break
      await delay(50)
    }
    return { skills, commands, plugins }
  } finally {
    await new Promise(resolve => {
      if (server.exitCode !== null || server.signalCode !== null || !server.pid) resolve()
      else {
        server.once('close', resolve)
        server.kill()
      }
    })
  }
}

export async function discoverDsh(nodeModules, state, projects, names) {
  const require = createRequire(resolve(nodeModules, '../package.json'))
  const load = name => import(pathToFileURL(require.resolve('@deepseek-ai/' + name)))
  const manifest = require.resolve('@deepseek-ai/dsh/package.json')
  assert.equal(require(manifest).version, '0.2.3-alpha.2')
  const { Context } = await load('cordis')
  const ctx = new Context()
  mkdirSync(state, { recursive: true })
  try {
    await ctx.plugin((await load('dsh-skill')).default)
    const skillPaths = async cwd => (await ctx.skills.list({ cwd }))
      .filter(skill => names.includes(skill.name)).map(skill => realpathSync(skill.path)).sort()
    for (const { cwd, receipt, outside } of projects) {
      assert.deepEqual(await skillPaths(cwd), [])
      const bridge = receipt.files.find(file => file.path.endsWith('index.mjs')).path
      const overlay = receipt.launchArguments.at(-1)
      const config = execFileSync(process.execPath, [
        resolve(manifest, '../lib/bin.js'), 'web', '--dump-config', '--patch', overlay,
      ], { cwd, env: { PATH: process.env.PATH, HOME: state, DSH_HOME: state, DSH_AGENTS_HOME: join(state, 'agents') },
        encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 })
      const serializedPaths = [bridge, JSON.stringify(bridge).slice(1, -1), pathToFileURL(bridge).href, bridge.split(sep).join('/')]
      assert.ok(serializedPaths.some(path => config.includes(path)), JSON.stringify({ bridge, overlay, found: config.split('\n').filter(line => /helm|patch/.test(line)).slice(0, 12) }))
      const module = await import(pathToFileURL(bridge))
      const plugin = await ctx.plugin(module)
      try {
        const expected = receipt.files.filter(file => file.path.endsWith('SKILL.md'))
          .map(({ path }) => realpathSync(path)).sort()
        assert.deepEqual(await skillPaths(cwd), expected)
        for (const other of outside) assert.deepEqual(await skillPaths(other), [])
        for (const name of names) assert.match((await ctx.skills.get(name, { cwd })).content, /pinned launcher/i)
      } finally { await plugin.dispose() }
      assert.deepEqual(await skillPaths(cwd), [])
    }
  } finally { await ctx.fiber.dispose() }
}
