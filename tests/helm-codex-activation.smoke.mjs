import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export async function discoverCodexSkills(binary, state, cwd) {
  const localHome = join(state, 'home')
  const codexHome = join(state, 'codex')
  mkdirSync(localHome, { recursive: true })
  mkdirSync(codexHome, { recursive: true })
  const canonicalCwd = realpathSync(cwd)
  const child = spawn(binary, [
    'app-server', '-c', 'mcp_servers={}', '-c', 'features.hooks=false', '-c', 'analytics.enabled=false',
    '-c', 'web_search="disabled"',
  ], {
    cwd: canonicalCwd,
    env: { PATH: process.env.PATH, HOME: localHome, USERPROFILE: localHome, CODEX_HOME: codexHome, TMPDIR: state },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const lines = createInterface({ input: child.stdout })
  child.stderr.resume()
  let timeout
  try {
    return await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Codex skill discovery timed out')), 15000)
      child.once('error', reject)
      child.once('exit', code => reject(new Error('Codex exited before discovery: ' + code)))
      child.stdin.once('error', reject)
      const send = request => child.stdin.write(JSON.stringify(request) + '\n')
      lines.on('line', line => {
        try {
          const message = JSON.parse(line)
          if (message.id !== 1 && message.id !== 2) return
          if (message.error) throw new Error(JSON.stringify(message.error))
          if (message.id === 1) {
            send({ method: 'initialized' })
            send({ id: 2, method: 'skills/list', params: { cwds: [canonicalCwd], forceReload: true } })
            return
          }
          const data = message.result?.data?.find(entry => realpathSync(entry.cwd) === canonicalCwd)
          assert.ok(data, JSON.stringify(message.result))
          resolve(data.skills)
        } catch (error) {
          reject(error)
        }
      })
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'helm-install-smoke', version: '1.0.0' } } })
    })
  } finally {
    clearTimeout(timeout)
    lines.close()
    await new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) resolve()
      else {
        child.once('close', resolve)
        child.kill()
      }
    })
  }
}
